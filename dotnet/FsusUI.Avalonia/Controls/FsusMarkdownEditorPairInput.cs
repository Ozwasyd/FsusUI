using System.Runtime.CompilerServices;
using static FsusUI.Avalonia.Controls.FsusMarkdownInputHelpers;

namespace FsusUI.Avalonia.Controls;

/// <summary>
/// One projection node consumed by the pair-input predicates. Mirrors the Web
/// <c>MarkdownStableProjection</c> node fields the resolver actually reads:
/// <c>kind</c> and <c>rawRange</c>. Offsets are UTF-16 code-unit offsets, the
/// same unit JavaScript strings and C# strings both use, so Web-frozen vector
/// offsets index C# strings directly.
/// </summary>
public sealed record FsusMarkdownPairInputNode(string Kind, FsusMarkdownSourceRange RawRange);

/// <summary>
/// Input for <see cref="FsusMarkdownEditorPairInput.Resolve"/>. Mirrors the Web
/// <c>resolveMarkdownPairInput</c> input object from
/// <c>vue/packages/components/markdown-editor/src/markdown-editor-pair-input.ts</c>.
/// When <see cref="Nodes"/> is null the resolver derives them from
/// <see cref="Source"/> with an internal scanner mirroring the Web predicates.
/// </summary>
public sealed record FsusMarkdownPairInputContext(
  string Source,
  FsusMarkdownEditorSelection Selection,
  string? Inserted = null,
  string? Key = null,
  bool Composing = false,
  bool Readonly = false,
  string? Mode = null,
  IReadOnlyList<FsusMarkdownPairInputNode>? Nodes = null);

/// <summary>
/// Output of <see cref="FsusMarkdownEditorPairInput.Resolve"/>. Mirrors the Web
/// <c>MarkdownPairInputPlan</c>: <c>action</c>, <c>transaction</c> (null on
/// passthrough), and the optional <c>rejected</c> reason.
/// </summary>
public sealed record FsusMarkdownPairInputPlan(
  string Action,
  FsusMarkdownEditorTransaction? Transaction,
  string? Rejected = null);

/// <summary>
/// Native port of the Web smart-pair input resolver
/// (<c>resolveMarkdownPairInput</c> in
/// <c>vue/packages/components/markdown-editor/src/markdown-editor-pair-input.ts</c>).
/// Equivalence is pinned by the frozen <c>pairInput</c> vectors in
/// <c>spec/avalonia/markdown-editor-input-vectors.json</c>.
/// </summary>
public static class FsusMarkdownEditorPairInput
{
  private static readonly ConditionalWeakTable<string, DerivedPairCache> DerivedRegionCache = new();
  private static readonly FsusMarkdownPairInputPlan PassthroughPlan = new("passthrough", null);
  private static readonly FsusMarkdownPairInputPlan ComposingRejectedPlan = new("passthrough", null, "composition-active");
  private static readonly FsusMarkdownPairInputPlan ReadonlyRejectedPlan = new("passthrough", null, "readonly");
  private static readonly FsusMarkdownPairInputPlan PreviewRejectedPlan = new("passthrough", null, "preview");
  private static readonly FsusMarkdownPairInputPlan DisabledContextPlan = new("passthrough", null, "disabled-context");

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static bool TryGetClose(char open, out char close)
  {
    switch (open)
    {
      case '(': close = ')'; return true;
      case '[': close = ']'; return true;
      case '{': close = '}'; return true;
      case '"': close = '"'; return true;
      case '\'': close = '\''; return true;
      case '`': close = '`'; return true;
      case '*': close = '*'; return true;
      case '_': close = '_'; return true;
      default: close = '\0'; return false;
    }
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static bool IsCloseChar(char c) =>
    c is ')' or ']' or '}' or '"' or '\'' or '`' or '*' or '_';

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static bool IsPairChar(char c) =>
    c is '(' or ')' or '[' or ']' or '{' or '}' or '"' or '\'' or '`' or '*' or '_';

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static string PairString(char open, char close) => open switch
  {
    '(' => "()",
    '[' => "[]",
    '{' => "{}",
    '"' => "\"\"",
    '\'' => "''",
    '`' => "``",
    '*' => "**",
    '_' => "__",
    _ => string.Concat(open, close),
  };

  /// <summary>
  /// Resolves one keystroke against the smart-pair contract, in the exact
  /// rejection order of the Web resolver: composing, readonly, preview mode,
  /// disabled context, then delete-pair / insert-fence / link-destination /
  /// apostrophe / skip-close / wrap / insert-pair / passthrough.
  /// </summary>
  public static FsusMarkdownPairInputPlan Resolve(FsusMarkdownPairInputContext context)
  {
    ArgumentNullException.ThrowIfNull(context);
    ArgumentNullException.ThrowIfNull(context.Source);
    ArgumentNullException.ThrowIfNull(context.Selection);
    var source = context.Source;
    var start = context.Selection.Start;
    var end = context.Selection.End;
    var collapsed = start == end;

    if (context.Composing)
    {
      return ComposingRejectedPlan;
    }
    if (context.Readonly)
    {
      return ReadonlyRejectedPlan;
    }
    if (context.Mode == "preview")
    {
      return PreviewRejectedPlan;
    }

    var isBackspace = context.Key == "backspace";
    var inserted = context.Inserted;
    if (!isBackspace &&
      (string.IsNullOrEmpty(inserted) || inserted.Length != 1 || !IsPairChar(inserted[0])))
    {
      return PassthroughPlan;
    }

    var nodes = context.Nodes;
    var derived = nodes is null ? DerivedContext(source, start) : default;

    if ((nodes is null ? derived.Disabled : ContextDisablesPairing(nodes, start)) ||
      IsEscaped(source, start))
    {
      return DisabledContextPlan;
    }

    if (isBackspace && collapsed && start > 0 && start < source.Length)
    {
      if (TryGetClose(source[start - 1], out var pairedClose) && pairedClose == source[start])
      {
        return new("delete-pair", TransactionOf(start - 1, start + 1, string.Empty, start - 1));
      }
    }

    if (string.IsNullOrEmpty(inserted))
    {
      return PassthroughPlan;
    }

    var ch = inserted[0];
    if (ch == '`' && collapsed)
    {
      var (lineStart, lineEnd) = LineBoundsAt(source, start);
      if (source.AsSpan(lineStart, start - lineStart).SequenceEqual("``") &&
        source.AsSpan(lineStart, lineEnd - lineStart).Trim().SequenceEqual("``"))
      {
        return new("insert-fence", TransactionOf(start, end, "`\n\n```", start + 2));
      }
    }

    if (nodes is null ? derived.InDestination : InsideLinkDestination(nodes, source, start))
    {
      return DisabledContextPlan;
    }

    if (ch == '\'' && collapsed && start > 0 && IsWordChar(source[start - 1]))
    {
      return PassthroughPlan;
    }

    if (IsCloseChar(ch) &&
      collapsed &&
      start < source.Length &&
      source[start] == ch)
    {
      return new("skip-close", TransactionOf(start, start, string.Empty, start + 1));
    }

    if (TryGetClose(ch, out var close))
    {
      if (!collapsed)
      {
        var selectedLen = end - start;
        var wrapped = string.Create(selectedLen + 2, (source, start, selectedLen, ch, close), static (dest, state) =>
        {
          dest[0] = state.ch;
          state.source.AsSpan(state.start, state.selectedLen).CopyTo(dest[1..]);
          dest[^1] = state.close;
        });
        return new(
          "wrap",
          TransactionOf(
            start,
            end,
            wrapped,
            start + 1,
            end + 1,
            context.Selection.Direction));
      }
      return new("insert-pair", TransactionOf(start, end, PairString(ch, close), start + 1));
    }

    return PassthroughPlan;
  }

  private static int LineEndAt(string source, int offset)
  {
    var index = source.IndexOf('\n', Math.Clamp(offset, 0, source.Length));
    return index == -1 ? source.Length : index;
  }

  /// <summary>Mirror of the Web <c>isEscaped</c>.</summary>
  private static bool IsEscaped(string source, int offset)
  {
    var slashes = 0;
    var index = offset - 1;
    while (index >= 0 && source[index] == '\\')
    {
      slashes += 1;
      index -= 1;
    }
    return (slashes & 1) == 1;
  }

  /// <summary>
  /// Mirror of the Web <c>isWordChar</c> regex <c>/[0-9A-Za-z\u00c0-\u024f]/</c>.
  /// The Web applies it to a single UTF-16 code unit; C# <see cref="char"/> is a
  /// UTF-16 code unit too, so surrogate halves fall outside every range exactly
  /// as they do in JavaScript.
  /// </summary>
  private static bool IsWordChar(char value) =>
    value is >= '0' and <= '9'
      or >= 'A' and <= 'Z'
      or >= 'a' and <= 'z'
      or >= '\u00c0' and <= '\u024f';

  /// <summary>Mirror of the Web <c>contextDisablesPairing</c>.</summary>
  private static bool ContextDisablesPairing(
    IReadOnlyList<FsusMarkdownPairInputNode> nodes,
    int offset)
  {
    for (var i = 0; i < nodes.Count; i += 1)
    {
      var node = nodes[i];
      if (node.RawRange.Start <= offset &&
        offset <= node.RawRange.End &&
        (node.Kind == "code" || node.Kind == "malformed"))
      {
        return true;
      }
    }
    return false;
  }

  /// <summary>Mirror of the Web <c>insideLinkDestination</c>.</summary>
  private static bool InsideLinkDestination(
    IReadOnlyList<FsusMarkdownPairInputNode> nodes,
    string source,
    int offset)
  {
    for (var i = 0; i < nodes.Count; i += 1)
    {
      var node = nodes[i];
      if (node.Kind != "link" && node.Kind != "image")
      {
        continue;
      }
      if (offset < node.RawRange.Start || offset > node.RawRange.End)
      {
        continue;
      }
      var sliceStart = Math.Clamp(node.RawRange.Start, 0, source.Length);
      var sliceEnd = Math.Clamp(offset, sliceStart, source.Length);
      if (source.AsSpan(sliceStart, sliceEnd - sliceStart).Contains("](", StringComparison.Ordinal))
      {
        return true;
      }
    }
    return false;
  }

  // Derived regions are private and ordered. Code and malformed regions block
  // pairing throughout. Links and images block it only from just after "](".
  private readonly struct PairRegion(int start, int end, int destinationStart = 0)
  {
    public readonly int Start = start;
    public readonly int End = end;
    public readonly int DestinationStart = destinationStart;
  }

  private sealed class DerivedPairCache(int scannedThrough, List<PairRegion>? regions)
  {
    public readonly int ScannedThrough = scannedThrough;
    public readonly List<PairRegion>? Regions = regions;
  }

  private static List<PairRegion>? GetOrDeriveRegions(string source, int offset)
  {
    if (source.Length < 256)
    {
      return DeriveRegions(source, offset);
    }
    if (DerivedRegionCache.TryGetValue(source, out var cache) && offset <= cache.ScannedThrough)
    {
      return cache.Regions;
    }
    // For repeated moves on the same source, grow the covered prefix
    // geometrically. An image starts at '!' but is discovered only at '[',
    // so lookahead must not cross that boundary ahead of the real caret.
    if (cache is not null && (uint)offset < (uint)source.Length)
    {
      var lookahead = Math.Min(offset, source.Length - offset);
      var image = source.AsSpan(offset, lookahead).IndexOf('!');
      offset += image < 0 ? lookahead : image;
    }
    var regions = DeriveRegions(source, offset);
    DerivedRegionCache.AddOrUpdate(source, new DerivedPairCache(offset, regions));
    return regions;
  }

  private static (bool Disabled, bool InDestination) DerivedContext(string source, int offset)
  {
    var regions = GetOrDeriveRegions(source, offset);
    if (regions is null)
    {
      return default;
    }
    var lo = 0;
    var hi = regions.Count;
    if (regions[^1].Start <= offset)
    {
      lo = hi;
    }
    while (lo < hi)
    {
      var mid = lo + ((hi - lo) >> 1);
      if (regions[mid].Start <= offset)
      {
        lo = mid + 1;
      }
      else
      {
        hi = mid;
      }
    }

    // Endpoints are inclusive. At a shared boundary check the preceding
    // region too, giving code and malformed syntax priority over a link.
    var inDestination = false;
    for (var i = lo - 1; i >= 0 && i >= lo - 2; i -= 1)
    {
      var region = regions[i];
      if (region.End < offset)
      {
        break;
      }
      if (region.DestinationStart == 0)
      {
        return (true, false);
      }
      inDestination |= offset >= region.DestinationStart;
    }
    return (false, inDestination);
  }

  private static List<PairRegion>? DeriveRegions(string source, int offset)
  {
    // A marker can follow indentation on the caret line. An open fence can
    // extend past that line and must be scanned through its closing marker.
    var horizon = (uint)offset < (uint)source.Length && !char.IsWhiteSpace(source[offset])
      ? offset + 1
      : LineEndAt(source, offset);
    // Plain text needs just one search for either kind of opening.
    var first = source.AsSpan(0, horizon).IndexOfAny('[', '`', '~');
    if (first < 0)
    {
      return null;
    }
    var fences = CollectFences(source, offset, horizon);

    // Only opening brackets through the caret can start a relevant link.
    // Its label and destination can end later, including on a later line.
    var limit = Math.Clamp(offset, -1, source.Length - 1) + 1;
    var prefix = source.AsSpan(0, limit);
    var cursor = first;
    var fence = 0;
    List<PairRegion>? regions = null;
    while (cursor < limit)
    {
      var relative = prefix[cursor..].IndexOf('[');
      if (relative < 0)
      {
        break;
      }
      var index = cursor + relative;
      if (fences is not null)
      {
        while (fence < fences.Count && fences[fence].End <= index)
        {
          (regions ??= []).Add(fences[fence++]);
        }
        if (fence < fences.Count && index >= fences[fence].Start)
        {
          cursor = fences[fence].End;
          continue;
        }
      }
      if (IsEscaped(source, index))
      {
        cursor = index + 1;
        continue;
      }
      var labelEnd = source.IndexOf(']', index + 1);
      if (labelEnd < 0)
      {
        break;
      }
      if (labelEnd + 1 >= source.Length || source[labelEnd + 1] != '(')
      {
        cursor = labelEnd + 1;
        continue;
      }
      var start = index > 0 && source[index - 1] == '!' && !IsEscaped(source, index - 1)
        ? index - 1
        : index;
      var destination = labelEnd + 2;
      // Stop at whichever comes first. Looking for the line end separately
      // would repeatedly rescan the suffix of a long line full of links.
      var stop = source.AsSpan(destination).IndexOfAny(')', '\n');
      var end = stop < 0 ? source.Length : destination + stop;
      var closed = end < source.Length && source[end] == ')';
      (regions ??= []).Add(closed
        ? new PairRegion(start, end + 1, destination)
        : new PairRegion(start, end));
      cursor = end + 1;
    }

    if (regions is null)
    {
      return fences;
    }
    if (fences is not null)
    {
      while (fence < fences.Count)
      {
        regions.Add(fences[fence++]);
      }
    }
    return regions;
  }

  private static List<PairRegion>? CollectFences(string source, int offset, int limit)
  {
    var span = source.AsSpan();
    var line = 0;
    var openChar = '\0';
    var openCount = 0;
    var openStart = 0;
    List<PairRegion>? fences = null;
    while (line < (openCount == 0 ? limit : source.Length))
    {
      var relative = openCount == 0
        ? span[line..limit].IndexOfAny('`', '~')
        : span[line..].IndexOf(openChar);
      if (relative < 0)
      {
        break;
      }
      var hit = line + relative;
      var start = line + span[line..hit].LastIndexOf('\n') + 1;
      if (openCount == 0 && start > offset)
      {
        break;
      }
      var end = LineEndAt(source, hit);
      if (span[start..hit].IsWhiteSpace())
      {
        // The hit is a fence character. Only the opening run can have
        // an info string. A close must consist entirely of its marker.
        var marker = span[hit..end].TrimEnd();
        var run = marker.IndexOfAnyExcept(marker[0]);
        if (openCount == 0)
        {
          var count = run < 0 ? marker.Length : run;
          if (count >= 3)
          {
            openChar = marker[0];
            openCount = count;
            openStart = start;
          }
        }
        else if (run < 0 && marker.Length >= openCount)
        {
          (fences ??= []).Add(new PairRegion(openStart, Math.Min(source.Length, end + 1)));
          openCount = 0;
        }
      }
      line = end + 1;
    }
    if (openCount != 0)
    {
      (fences ??= []).Add(new PairRegion(openStart, source.Length));
    }
    return fences;
  }
}
