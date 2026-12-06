using System.Buffers;
using System.Collections.Frozen;
using System.Globalization;
using System.Text;

namespace FsusUI.Avalonia.Controls;

public sealed record FsusMarkdownClipboardItem(string Type, string? Text = null);

public sealed record FsusMarkdownClipboardFileRef(string Name, long Size, string Type);

public sealed record FsusMarkdownClipboardPasteContext(
  string Source,
  FsusMarkdownEditorSelection Selection,
  IReadOnlyList<FsusMarkdownClipboardItem>? Items = null,
  IReadOnlyList<FsusMarkdownClipboardFileRef>? Files = null,
  string Origin = "paste",
  bool Composing = false,
  bool Readonly = false,
  bool Disabled = false,
  FsusMarkdownEditorMode? Mode = null,
  int? Revision = null,
  int? ExpectedRevision = null,
  int? MaxPasteUnits = null,
  FsusMarkdownDocumentIdentity? CurrentIdentity = null,
  FsusMarkdownDocumentIdentity? DocumentIdentity = null);

public sealed record FsusMarkdownClipboardAttachmentIntent(
  IReadOnlyList<FsusMarkdownClipboardFileRef> Files,
  string Kind,
  string Origin,
  FsusMarkdownEditorSelection Selection,
  FsusMarkdownDocumentIdentity? DocumentIdentity = null,
  int? Revision = null);

public sealed record FsusMarkdownClipboardPastePlan(
  string Action,
  object? AttachmentIntent,
  string Identity,
  string Insert,
  string? Mime,
  string? Rejected,
  FsusMarkdownEditorTransaction? Transaction);

/// <summary>
/// Pure port of the Web clipboard authority
/// (vue/packages/components/markdown-editor/src/markdown-editor-clipboard.ts,
/// resolveMarkdownClipboardPaste). Payload in, plan out; no clipboard I/O.
/// </summary>
public static class FsusMarkdownEditorClipboardInput
{
  public const int MarkdownClipboardMaxPasteUnits = 262_144;

  private static readonly string[] MarkdownMime = ["text/markdown", "text/x-markdown"];

  private static readonly SearchValues<char> HtmlSpecialChars =
    SearchValues.Create(['<', '&', '\u00a0']);

  private static readonly SearchValues<char> TagNameDelimiters =
    SearchValues.Create([' ', '\t', '\n', '\r', '\f', '\v', '/']);

  private static readonly FrozenSet<string> BlockBreak = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
  {
    "p", "div", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6",
    "blockquote", "pre", "section", "article", "br", "hr", "table", "ul", "ol",
  }.ToFrozenSet(StringComparer.OrdinalIgnoreCase);

  private static readonly FrozenSet<string>.AlternateLookup<ReadOnlySpan<char>> BlockBreakLookup =
    BlockBreak.GetAlternateLookup<ReadOnlySpan<char>>();

  private static readonly FrozenSet<string> SkipTags = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
  {
    "script", "style", "noscript", "template",
  }.ToFrozenSet(StringComparer.OrdinalIgnoreCase);

  private static readonly FrozenSet<string>.AlternateLookup<ReadOnlySpan<char>> SkipTagsLookup =
    SkipTags.GetAlternateLookup<ReadOnlySpan<char>>();

  public static FsusMarkdownClipboardPastePlan Resolve(FsusMarkdownClipboardPasteContext context)
  {
    ArgumentNullException.ThrowIfNull(context);
    var origin = context.Origin ?? "paste";
    var selection = context.Selection;
    var rejected = GateClipboard(context);
    if (rejected is not null)
    {
      return RejectedPaste(rejected, origin, selection, context.Revision);
    }

    var files = context.Files ?? [];
    if (files.Count > 0)
    {
      var bodyBuilder = new StringBuilder(files.Count * 24);
      var fileArray = new FsusMarkdownClipboardFileRef[files.Count];
      for (var i = 0; i < files.Count; i += 1)
      {
        var file = files[i];
        fileArray[i] = file;
        if (i > 0)
        {
          _ = bodyBuilder.Append('|');
        }
        _ = bodyBuilder
          .Append(file.Name)
          .Append(':')
          .Append(file.Size.ToString(CultureInfo.InvariantCulture))
          .Append(':')
          .Append(file.Type);
      }
      var body = bodyBuilder.ToString();
      var identity = ClipboardIdentity(origin, "attachment-intent", "files", selection, context.Revision, body);
      return new FsusMarkdownClipboardPastePlan(
        "attachment-intent",
        new FsusMarkdownClipboardAttachmentIntent(
          fileArray,
          "attachment",
          origin,
          selection,
          context.DocumentIdentity,
          context.Revision),
        identity,
        string.Empty,
        "files",
        null,
        null);
    }

    var items = context.Items ?? [];
    var markdown = FirstMarkdownText(items);
    var plain = ItemText(items, "text/plain");
    var html = ItemText(items, "text/html");

    var action = "noop";
    string? mime = null;
    var insert = string.Empty;

    if (markdown is not null)
    {
      action = "markdown-source";
      mime = markdown.Value.Mime;
      insert = markdown.Value.Text;
    }
    else if (plain is not null)
    {
      action = "plain-text";
      mime = "text/plain";
      insert = plain;
    }
    else if (html is not null)
    {
      action = "html-plain";
      mime = "text/html";
      insert = HtmlToSafePlainText(html);
    }

    insert = SanitizeInsert(insert);
    var budget = context.MaxPasteUnits ?? MarkdownClipboardMaxPasteUnits;
    if (insert.Length > budget)
    {
      return RejectedPaste("budget-exceeded", origin, selection, context.Revision);
    }
    if (action == "noop" || insert.Length == 0)
    {
      return new FsusMarkdownClipboardPastePlan(
        "noop",
        null,
        ClipboardIdentity(origin, "noop", mime, selection, context.Revision, string.Empty),
        string.Empty,
        mime,
        "empty",
        null);
    }

    var pasteIdentity = ClipboardIdentity(origin, action, mime, selection, context.Revision, insert);
    return new FsusMarkdownClipboardPastePlan(
      action,
      null,
      pasteIdentity,
      insert,
      mime,
      null,
      TransactionOf(selection, insert, origin, context.Revision, pasteIdentity, mime));
  }

  public static string HtmlToSafePlainText(string html)
  {
    var span = html.AsSpan();
    if (span.IndexOfAny(HtmlSpecialChars) < 0)
    {
      return html;
    }
    var rented = ArrayPool<char>.Shared.Rent(span.Length);
    try
    {
      var dest = rented.AsSpan();
      var written = 0;
      var index = 0;
      var skipDepth = 0;
      while (index < span.Length)
      {
        if (skipDepth > 0)
        {
          var nextTagRel = span[index..].IndexOf('<');
          if (nextTagRel < 0)
          {
            break;
          }
          index += nextTagRel;
        }
        else
        {
          var specialRel = span[index..].IndexOfAny(HtmlSpecialChars);
          if (specialRel < 0)
          {
            var tail = span[index..];
            tail.CopyTo(dest.Slice(written));
            written += tail.Length;
            break;
          }
          if (specialRel > 0)
          {
            span.Slice(index, specialRel).CopyTo(dest.Slice(written));
            written += specialRel;
            index += specialRel;
          }
        }

        var current = span[index];
        if (current == '<')
        {
          var closeRel = span[(index + 1)..].IndexOf('>');
          if (closeRel == -1)
          {
            break;
          }
          var close = index + 1 + closeRel;
          var raw = span.Slice(index + 1, closeRel).Trim();
          var isClose = !raw.IsEmpty && raw[0] == '/';
          var trimmedStart = raw.TrimStart('/');
          var sep = trimmedStart.IndexOfAny(TagNameDelimiters);
          var name = sep >= 0 ? trimmedStart[..sep] : trimmedStart;
          if (SkipTagsLookup.Contains(name))
          {
            skipDepth = isClose ? Math.Max(0, skipDepth - 1) : skipDepth + 1;
          }
          else if (skipDepth == 0 && BlockBreakLookup.Contains(name))
          {
            if (written == 0 || dest[written - 1] != '\n')
            {
              dest[written++] = '\n';
            }
          }
          index = close + 1;
          continue;
        }
        if (current == '&')
        {
          var maxLen = Math.Min(12, span.Length - (index + 1));
          var semiRel = span.Slice(index + 1, maxLen).IndexOf(';');
          if (semiRel != -1 && semiRel + 1 < 12)
          {
            var decoded = DecodeEntity(span.Slice(index + 1, semiRel));
            if (decoded.Length > 0)
            {
              decoded.AsSpan().CopyTo(dest.Slice(written));
              written += decoded.Length;
            }
            index = index + 1 + semiRel + 1;
            continue;
          }
          dest[written++] = '&';
          index += 1;
          continue;
        }
        dest[written++] = ' ';
        index += 1;
      }
      return written == 0 ? string.Empty : new string(rented, 0, written);
    }
    finally
    {
      ArrayPool<char>.Shared.Return(rented);
    }
  }

  private static string? GateClipboard(FsusMarkdownClipboardPasteContext context)
  {
    if (context.Composing)
    {
      return "composition-active";
    }
    if (context.Readonly)
    {
      return "readonly";
    }
    if (context.Disabled)
    {
      return "disabled";
    }
    if (context.Mode == FsusMarkdownEditorMode.Preview)
    {
      return "preview";
    }
    if (context.ExpectedRevision is int expected &&
      context.Revision is int revision &&
      expected != revision)
    {
      return "stale-document";
    }
    if (!SameDocument(context.DocumentIdentity, context.CurrentIdentity))
    {
      return "stale-document";
    }
    return null;
  }

  private static bool SameDocument(
    FsusMarkdownDocumentIdentity? left,
    FsusMarkdownDocumentIdentity? right)
  {
    if (left is null || right is null)
    {
      return true;
    }
    return string.Equals(left.Id, right.Id, StringComparison.Ordinal) && left.Epoch == right.Epoch;
  }

  private static FsusMarkdownClipboardPastePlan RejectedPaste(
    string rejected,
    string origin,
    FsusMarkdownEditorSelection selection,
    int? revision) =>
    new(
      "noop",
      null,
      ClipboardIdentity(origin, "reject", null, selection, revision, rejected),
      string.Empty,
      null,
      rejected,
      null);

  private static FsusMarkdownEditorTransaction TransactionOf(
    FsusMarkdownEditorSelection selection,
    string insert,
    string origin,
    int? revision,
    string identity,
    string? mime)
  {
    var caret = selection.Start + insert.Length;
    return new FsusMarkdownEditorTransaction(
      [new FsusMarkdownEditorChange(selection.Start, selection.End, insert)],
      History: "separate",
      Origin: origin,
      ExpectedRevision: revision,
      Selection: new FsusMarkdownEditorSelection(caret, caret, selection.Direction ?? "none"),
      Metadata: new Dictionary<string, object?>(StringComparer.Ordinal)
      {
        ["clipboard"] = origin,
        ["identity"] = identity,
        ["mime"] = mime,
      });
  }

  private static string? ItemText(IReadOnlyList<FsusMarkdownClipboardItem> items, string type)
  {
    for (var i = 0; i < items.Count; i += 1)
    {
      var item = items[i];
      if (string.Equals(item.Type, type, StringComparison.Ordinal))
      {
        return item.Text;
      }
    }
    return null;
  }

  private static (string Mime, string Text)? FirstMarkdownText(
    IReadOnlyList<FsusMarkdownClipboardItem> items)
  {
    foreach (var type in MarkdownMime)
    {
      var text = ItemText(items, type);
      if (text is not null)
      {
        return (type, text);
      }
    }
    return null;
  }

  private static string SanitizeInsert(string value)
  {
    var span = value.AsSpan();
    if (span.TrimStart().StartsWith("data:", StringComparison.OrdinalIgnoreCase) &&
      HasDataUrl(span))
    {
      return string.Empty;
    }
    var firstIdx = value.IndexOf("syn:", StringComparison.Ordinal);
    if (firstIdx < 0)
    {
      return value;
    }
    return StripInternalTokens(value, firstIdx);
  }

  private static bool HasDataUrl(ReadOnlySpan<char> span)
  {
    var pos = 0;
    while (pos < span.Length)
    {
      var rel = span[pos..].IndexOf("data:", StringComparison.OrdinalIgnoreCase);
      if (rel < 0)
      {
        return false;
      }
      var after = pos + rel + 5;
      if (after < span.Length && !IsDataUrlTerminator(span[after]))
      {
        return true;
      }
      pos = after;
    }
    return false;
  }

  private static bool IsDataUrlTerminator(char c) =>
    char.IsWhiteSpace(c) || c is '"' or '\'' or '<' or '>';

  private static string StripInternalTokens(string value, int firstIdx)
  {
    var span = value.AsSpan();
    char[]? rented = null;
    var written = 0;
    var copyStart = 0;
    var pos = firstIdx;
    try
    {
      while (pos < span.Length)
      {
        var end = pos + 4;
        while (end < span.Length && IsInternalTokenChar(span[end]))
        {
          end += 1;
        }
        if (end > pos + 4)
        {
          rented ??= ArrayPool<char>.Shared.Rent(span.Length);
          var segLen = pos - copyStart;
          if (segLen > 0)
          {
            span.Slice(copyStart, segLen).CopyTo(rented.AsSpan(written));
            written += segLen;
          }
          copyStart = end;
          pos = end;
        }
        else
        {
          pos += 4;
        }
        if (pos >= span.Length)
        {
          break;
        }
        var nextRel = span[pos..].IndexOf("syn:", StringComparison.Ordinal);
        if (nextRel < 0)
        {
          break;
        }
        pos += nextRel;
      }
      if (rented is null)
      {
        return value;
      }
      if (copyStart < span.Length)
      {
        var tail = span[copyStart..];
        tail.CopyTo(rented.AsSpan(written));
        written += tail.Length;
      }
      return written == 0 ? string.Empty : new string(rented, 0, written);
    }
    finally
    {
      if (rented is not null)
      {
        ArrayPool<char>.Shared.Return(rented);
      }
    }
  }

  private static bool IsInternalTokenChar(char c) =>
    char.IsAsciiLetterOrDigit(c) || c is ':' or '_' or '-';

  private static string ClipboardIdentity(
    string origin,
    string action,
    string? mime,
    FsusMarkdownEditorSelection selection,
    int? revision,
    string body) =>
    string.Create(CultureInfo.InvariantCulture,
      $"clipboard:{origin}:{action}:{mime ?? "none"}:{selection.Start}:{selection.End}:{revision ?? 0}:{FsusMarkdownInputHelpers.HashText(body)}");

  private static string DecodeEntity(ReadOnlySpan<char> body)
  {
    if (body.SequenceEqual("amp")) return "&";
    if (body.SequenceEqual("lt")) return "<";
    if (body.SequenceEqual("gt")) return ">";
    if (body.SequenceEqual("quot")) return "\"";
    if (body.SequenceEqual("apos") || body.SequenceEqual("#39")) return "'";
    if (body.SequenceEqual("nbsp")) return " ";
    if (body.Length >= 2 && body[0] == '#' && body[1] is 'x' or 'X')
    {
      return int.TryParse(body[2..], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var code)
        ? FromCodePoint(code)
        : string.Empty;
    }
    if (body.Length >= 1 && body[0] == '#')
    {
      return int.TryParse(body[1..], NumberStyles.Integer, CultureInfo.InvariantCulture, out var code)
        ? FromCodePoint(code)
        : string.Empty;
    }
    return string.Empty;
  }

  private static string FromCodePoint(int code)
  {
    if ((uint)code > 0x10FFFFu)
    {
      return string.Empty;
    }
    if (code >= 0xD800 && code <= 0xDFFF)
    {
      return ((char)code).ToString();
    }
    return char.ConvertFromUtf32(code);
  }
}
