using Avalonia.Controls;
using Avalonia.Media;
using System.Buffers;
using System.Collections.ObjectModel;
using System.Globalization;
using System.Runtime.CompilerServices;

namespace FsusUI.Avalonia.Localization;

public sealed record FsusAvaloniaLocale(
  string Name,
  string CultureName,
  IReadOnlyDictionary<string, string> Messages);

public sealed class FsusAvaloniaLocaleChangedEventArgs(
  FsusAvaloniaLocale locale) : EventArgs
{
  public FsusAvaloniaLocale Locale { get; } = locale;
}

public sealed class FsusAvaloniaLocaleProvider
{
  private readonly Dictionary<string, FsusAvaloniaLocale> locales = new(StringComparer.OrdinalIgnoreCase);
  private readonly Dictionary<string, string> documentedMissingKeys = new(StringComparer.Ordinal);
  private readonly Dictionary<string, CompiledMessage> resolvedMessages = new(StringComparer.Ordinal);
  private string[] currentFallbackChain = ["en"];
  private bool resolvedMessagesDirty = true;

  private readonly struct CompiledMessage(string raw, string[]? literals, string[]? tokens, string[]? rawTokens)
  {
    public readonly string Raw = raw;
    public readonly string[]? Literals = literals;
    public readonly string[]? Tokens = tokens;
    public readonly string[]? RawTokens = rawTokens;

    public static CompiledMessage Compile(string message)
    {
      var open = message.IndexOf('{');
      if (open < 0)
      {
        return new CompiledMessage(message, null, null, null);
      }

      List<string>? literals = null;
      List<string>? tokens = null;
      List<string>? rawTokens = null;
      var cursor = 0;

      while (open >= 0)
      {
        var close = message.IndexOf('}', open + 1);
        if (close < 0)
        {
          break;
        }

        // Advance past any nested '{' so "{{total}}" binds the innermost "{total}".
        var innerOpen = message.IndexOf('{', open + 1);
        if (innerOpen >= 0 && innerOpen < close)
        {
          open = innerOpen;
          continue;
        }

        literals ??= [];
        tokens ??= [];
        rawTokens ??= [];

        literals.Add(message.Substring(cursor, open - cursor));
        tokens.Add(message.Substring(open + 1, close - open - 1));
        rawTokens.Add(message.Substring(open, close - open + 1));

        cursor = close + 1;
        open = cursor < message.Length ? message.IndexOf('{', cursor) : -1;
      }

      if (tokens is null)
      {
        return new CompiledMessage(message, null, null, null);
      }

      literals!.Add(cursor < message.Length ? message.Substring(cursor) : string.Empty);
      return new CompiledMessage(message, literals.ToArray(), tokens.ToArray(), rawTokens!.ToArray());
    }
  }

  private FsusAvaloniaLocaleProvider(IEnumerable<FsusAvaloniaLocale> initialLocales)
  {
    foreach (var locale in initialLocales)
    {
      locales[Normalize(locale.Name)] = locale;
    }

    SetCulture("en");
  }

  public event EventHandler<FsusAvaloniaLocaleChangedEventArgs>? CultureChanged;

  public FsusAvaloniaLocale CurrentLocale { get; private set; } =
    new("en", "en-US", new ReadOnlyDictionary<string, string>(new Dictionary<string, string>()));

  public CultureInfo Culture { get; private set; } = CultureInfo.GetCultureInfo("en-US");

  public FlowDirection FlowDirection =>
    Culture.TextInfo.IsRightToLeft ? FlowDirection.RightToLeft : FlowDirection.LeftToRight;

  public static FsusAvaloniaLocaleProvider CreateDefault() =>
    new(
    [
      new FsusAvaloniaLocale("en", "en-US", new Dictionary<string, string>
      {
        ["el.dialog.close"] = "Close this dialog",
        ["el.messagebox.confirm"] = "OK",
        ["el.messagebox.cancel"] = "Cancel",
        ["el.pagination.total"] = "Total {total}",
        ["el.select.noData"] = "No data",
        ["el.select.loading"] = "Loading",
      }),
      new FsusAvaloniaLocale("zh-cn", "zh-CN", new Dictionary<string, string>
      {
        ["el.messagebox.confirm"] = "确定",
        ["el.messagebox.cancel"] = "取消",
        ["el.pagination.total"] = "共 {total} 条",
        ["el.select.noData"] = "无数据",
        ["el.select.loading"] = "加载中",
      }),
      new FsusAvaloniaLocale("ar", "ar", new Dictionary<string, string>()),
    ]);

  public void RegisterLocale(FsusAvaloniaLocale locale)
  {
    locales[Normalize(locale.Name)] = locale;
    resolvedMessagesDirty = true;
  }

  public void SetCulture(string localeName)
  {
    var normalized = Normalize(localeName);
    if (!locales.TryGetValue(normalized, out var locale))
    {
      locale = new FsusAvaloniaLocale(
        normalized,
        CultureNameFromLocale(normalized),
        new Dictionary<string, string>());
      locales[normalized] = locale;
    }

    CurrentLocale = locale;
    currentFallbackChain = BuildFallbackChain(locale.Name);
    resolvedMessagesDirty = true;
    Culture = CultureInfo.GetCultureInfo(locale.CultureName);
    CultureChanged?.Invoke(this, new FsusAvaloniaLocaleChangedEventArgs(locale));
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private void EnsureResolvedMessages()
  {
    if (resolvedMessagesDirty)
    {
      RebuildResolvedMessages();
    }
  }

  [MethodImpl(MethodImplOptions.NoInlining)]
  private void RebuildResolvedMessages()
  {
    resolvedMessages.Clear();
    // Apply from lowest-priority fallback up to highest-priority locale so higher wins.
    foreach (var kv in documentedMissingKeys)
    {
      resolvedMessages[kv.Key] = CompiledMessage.Compile(kv.Value);
    }
    var chain = currentFallbackChain;
    for (var i = chain.Length - 1; i >= 0; i -= 1)
    {
      if (locales.TryGetValue(chain[i], out var locale))
      {
        foreach (var kv in locale.Messages)
        {
          resolvedMessages[kv.Key] = CompiledMessage.Compile(kv.Value);
        }
      }
    }
    resolvedMessagesDirty = false;
  }

  public string T(
    string key,
    IReadOnlyDictionary<string, object?>? replacements = null)
  {
    EnsureResolvedMessages();
    if (resolvedMessages.TryGetValue(key, out var compiled))
    {
      if (replacements is null || compiled.Tokens is null || replacements.Count == 0)
      {
        return compiled.Raw;
      }

      return FormatCompiled(in compiled, replacements);
    }

    // Fallback in case a caller mutated an existing locale's Messages dictionary in place.
    var fallbackChain = currentFallbackChain;
    for (var i = 0; i < fallbackChain.Length; i += 1)
    {
      if (locales.TryGetValue(fallbackChain[i], out var locale) &&
        locale.Messages.TryGetValue(key, out var liveMessage))
      {
        var liveCompiled = CompiledMessage.Compile(liveMessage);
        resolvedMessages[key] = liveCompiled;
        if (replacements is null || liveCompiled.Tokens is null || replacements.Count == 0)
        {
          return liveCompiled.Raw;
        }

        return FormatCompiled(in liveCompiled, replacements);
      }
    }

    throw new KeyNotFoundException(
      $"Missing stable locale key '{key}' for '{CurrentLocale.Name}'.");
  }

  public void DocumentMissingKey(string key, string fallback)
  {
    documentedMissingKeys[key] = fallback;
    resolvedMessagesDirty = true;
  }

  public string FormatDate(DateTime value, string format = "g") =>
    value.ToString(format, Culture);

  public string FormatNumber(decimal value, string format = "G") =>
    value.ToString(format, Culture);

  private static string[] BuildFallbackChain(string localeName)
  {
    var normalized = Normalize(localeName);
    var chain = new List<string>(3) { normalized };
    var dash = normalized.IndexOf('-', StringComparison.Ordinal);
    if (dash > 0)
    {
      chain.Add(normalized[..dash]);
    }

    if (!chain.Contains("en", StringComparer.OrdinalIgnoreCase))
    {
      chain.Add("en");
    }

    return chain.ToArray();
  }

  private static string FormatCompiled(
    in CompiledMessage compiled,
    IReadOnlyDictionary<string, object?> replacements)
  {
    var literals = compiled.Literals!;
    var tokens = compiled.Tokens!;
    var rawTokens = compiled.RawTokens!;
    var dict = replacements as Dictionary<string, object?>;

    Span<char> buf = stackalloc char[128];
    var written = 0;
    var replacedAny = false;

    for (var i = 0; i < tokens.Length; i += 1)
    {
      var lit = literals[i];
      if (lit.Length > 0)
      {
        if (written + lit.Length > buf.Length)
        {
          return FormatCompiledHeap(in compiled, replacements);
        }
        lit.AsSpan().CopyTo(buf[written..]);
        written += lit.Length;
      }

      var found = dict is not null
        ? dict.TryGetValue(tokens[i], out var value)
        : replacements.TryGetValue(tokens[i], out value);

      if (!found)
      {
        var raw = rawTokens[i];
        if (written + raw.Length > buf.Length)
        {
          return FormatCompiledHeap(in compiled, replacements);
        }
        raw.AsSpan().CopyTo(buf[written..]);
        written += raw.Length;
        continue;
      }

      replacedAny = true;
      if (value is null)
      {
        continue;
      }
      if (value is string s)
      {
        if (s.Length > 0)
        {
          if (written + s.Length > buf.Length)
          {
            return FormatCompiledHeap(in compiled, replacements);
          }
          s.AsSpan().CopyTo(buf[written..]);
          written += s.Length;
        }
      }
      else if (value is int iv)
      {
        if (!iv.TryFormat(buf[written..], out var cw, default, CultureInfo.InvariantCulture))
        {
          return FormatCompiledHeap(in compiled, replacements);
        }
        written += cw;
      }
      else if (value is long lv)
      {
        if (!lv.TryFormat(buf[written..], out var cw, default, CultureInfo.InvariantCulture))
        {
          return FormatCompiledHeap(in compiled, replacements);
        }
        written += cw;
      }
      else if (value is double dv)
      {
        if (!dv.TryFormat(buf[written..], out var cw, default, CultureInfo.InvariantCulture))
        {
          return FormatCompiledHeap(in compiled, replacements);
        }
        written += cw;
      }
      else if (value is decimal decv)
      {
        if (!decv.TryFormat(buf[written..], out var cw, default, CultureInfo.InvariantCulture))
        {
          return FormatCompiledHeap(in compiled, replacements);
        }
        written += cw;
      }
      else if (value is ISpanFormattable sf)
      {
        if (!sf.TryFormat(buf[written..], out var cw, default, CultureInfo.InvariantCulture))
        {
          return FormatCompiledHeap(in compiled, replacements);
        }
        written += cw;
      }
      else
      {
        var formatted = Convert.ToString(value, CultureInfo.InvariantCulture);
        if (!string.IsNullOrEmpty(formatted))
        {
          if (written + formatted.Length > buf.Length)
          {
            return FormatCompiledHeap(in compiled, replacements);
          }
          formatted.AsSpan().CopyTo(buf[written..]);
          written += formatted.Length;
        }
      }
    }

    if (!replacedAny)
    {
      return compiled.Raw;
    }

    var tail = literals[tokens.Length];
    if (tail.Length > 0)
    {
      if (written + tail.Length > buf.Length)
      {
        return FormatCompiledHeap(in compiled, replacements);
      }
      tail.AsSpan().CopyTo(buf[written..]);
      written += tail.Length;
    }

    return new string(buf[..written]);
  }

  [MethodImpl(MethodImplOptions.NoInlining)]
  private static string FormatCompiledHeap(
    in CompiledMessage compiled,
    IReadOnlyDictionary<string, object?> replacements)
  {
    var literals = compiled.Literals!;
    var tokens = compiled.Tokens!;
    var rawTokens = compiled.RawTokens!;
    var rented = ArrayPool<char>.Shared.Rent(Math.Max(256, compiled.Raw.Length * 2));
    var written = 0;
    var replacedAny = false;
    try
    {
      for (var i = 0; i < tokens.Length; i += 1)
      {
        AppendHeapSpan(literals[i].AsSpan(), ref rented, ref written);
        if (!replacements.TryGetValue(tokens[i], out var value))
        {
          AppendHeapSpan(rawTokens[i].AsSpan(), ref rented, ref written);
          continue;
        }
        replacedAny = true;
        if (value is null)
        {
          continue;
        }
        if (value is string s)
        {
          AppendHeapSpan(s.AsSpan(), ref rented, ref written);
        }
        else if (value is ISpanFormattable sf)
        {
          EnsureHeapCapacity(64, ref rented, written);
          int cw;
          while (!sf.TryFormat(rented.AsSpan(written), out cw, default, CultureInfo.InvariantCulture))
          {
            EnsureHeapCapacity(rented.Length - written + 128, ref rented, written);
          }
          written += cw;
        }
        else
        {
          var formatted = Convert.ToString(value, CultureInfo.InvariantCulture);
          if (!string.IsNullOrEmpty(formatted))
          {
            AppendHeapSpan(formatted.AsSpan(), ref rented, ref written);
          }
        }
      }
      if (!replacedAny)
      {
        return compiled.Raw;
      }
      AppendHeapSpan(literals[tokens.Length].AsSpan(), ref rented, ref written);
      return new string(rented, 0, written);
    }
    finally
    {
      ArrayPool<char>.Shared.Return(rented);
    }
  }

  private static void EnsureHeapCapacity(int additional, ref char[] rented, int written)
  {
    var needed = written + additional;
    if (needed <= rented.Length)
    {
      return;
    }
    var next = ArrayPool<char>.Shared.Rent(Math.Max(rented.Length * 2, needed));
    rented.AsSpan(0, written).CopyTo(next);
    ArrayPool<char>.Shared.Return(rented);
    rented = next;
  }

  private static void AppendHeapSpan(ReadOnlySpan<char> source, ref char[] rented, ref int written)
  {
    if (source.IsEmpty)
    {
      return;
    }
    EnsureHeapCapacity(source.Length, ref rented, written);
    source.CopyTo(rented.AsSpan(written));
    written += source.Length;
  }

  private static string Normalize(string localeName) =>
    string.IsNullOrWhiteSpace(localeName)
      ? "en"
      : localeName.Trim().Replace('_', '-').ToLowerInvariant();

  private static string CultureNameFromLocale(string localeName) =>
    localeName switch
    {
      "en" => "en-US",
      "zh-cn" => "zh-CN",
      _ => localeName,
    };
}

public class FsusLocalizedText : TextBlock
{
  private readonly FsusAvaloniaLocaleProvider provider;
  private string key = string.Empty;

  public FsusLocalizedText(FsusAvaloniaLocaleProvider provider)
  {
    this.provider = provider;
    var subscription = new WeakCultureSubscription(provider, this);
    provider.CultureChanged += subscription.OnCultureChanged;
  }

  private sealed class WeakCultureSubscription(
    FsusAvaloniaLocaleProvider provider,
    FsusLocalizedText target)
  {
    private readonly WeakReference<FsusLocalizedText> weakTarget = new(target);

    public void OnCultureChanged(object? sender, FsusAvaloniaLocaleChangedEventArgs args)
    {
      if (weakTarget.TryGetTarget(out var text))
      {
        text.RefreshText();
      }
      else
      {
        provider.CultureChanged -= OnCultureChanged;
      }
    }
  }

  public string Key
  {
    get => key;
    set
    {
      key = value;
      RefreshText();
    }
  }

  private void RefreshText()
  {
    if (!string.IsNullOrWhiteSpace(key))
    {
      Text = provider.T(key);
      FlowDirection = provider.FlowDirection;
    }
  }
}
