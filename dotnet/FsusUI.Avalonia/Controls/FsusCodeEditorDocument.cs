using System.Buffers;

namespace FsusUI.Avalonia.Controls;

public enum FsusCodeEditorChangeOrigin
{
  User,
  External,
}

public enum FsusCodeEditorHighlightKind
{
  Marker,
  Heading,
  Emphasis,
  InlineCode,
  Link,
}

public sealed record FsusCodeEditorPosition(int Offset, int Line, int Column);

public sealed record FsusCodeEditorSelection(int Start, int End)
{
  public int Length => Math.Max(0, End - Start);

  public bool IsCollapsed => Start == End;
}

public sealed record FsusCodeEditorHighlightSpan(
  int Start,
  int Length,
  FsusCodeEditorHighlightKind Kind);

public sealed record FsusCodeEditorMatch(int Start, int Length, int Index);

public sealed record FsusCodeEditorScrollPosition(
  double HorizontalOffset,
  double VerticalOffset,
  int AnchorLine);

public sealed class FsusCodeEditorDocumentChangedEventArgs(
  FsusMarkdownDocumentIdentity documentIdentity,
  string text,
  FsusCodeEditorChangeOrigin origin,
  int revision) : EventArgs
{
  public FsusMarkdownDocumentIdentity DocumentIdentity { get; } = documentIdentity;

  public string Text { get; } = text;

  public FsusCodeEditorChangeOrigin Origin { get; } = origin;

  public int Revision { get; } = revision;
}

public sealed class FsusCodeEditorSelectionChangedEventArgs(
  FsusCodeEditorSelection selection,
  FsusCodeEditorPosition caret) : EventArgs
{
  public FsusCodeEditorSelection Selection { get; } = selection;

  public FsusCodeEditorPosition Caret { get; } = caret;
}

internal sealed class FsusCodeEditorDocumentMap
{
  private readonly int[] lineStarts;
  private readonly int splitLine;
  private readonly int suffixDelta;

  private FsusCodeEditorDocumentMap(
    string text,
    int[] lineStarts,
    int splitLine,
    int suffixDelta)
  {
    Text = text;
    this.lineStarts = lineStarts;
    this.splitLine = splitLine;
    this.suffixDelta = suffixDelta;
  }

  public string Text { get; }

  public int LineCount => lineStarts.Length;

  private static readonly SearchValues<char> LineBreakChars = SearchValues.Create('\r', '\n');

  public static FsusCodeEditorDocumentMap Create(string text)
  {
    ArgumentNullException.ThrowIfNull(text);
    var starts = new List<int> { 0 };
    var span = text.AsSpan();
    var pos = 0;
    while (pos < span.Length)
    {
      var rel = span[pos..].IndexOfAny(LineBreakChars);
      if (rel < 0)
      {
        break;
      }
      var offset = pos + rel;
      if (span[offset] == '\r' && offset + 1 < span.Length && span[offset + 1] == '\n')
      {
        offset += 1;
      }
      pos = offset + 1;
      starts.Add(pos);
    }
    var array = starts.ToArray();
    return new(text, array, array.Length, 0);
  }

  public FsusCodeEditorDocumentMap ApplyEdit(
    string newText,
    int from,
    int to,
    string insert)
  {
    ArgumentNullException.ThrowIfNull(newText);
    ArgumentNullException.ThrowIfNull(insert);
    var oldText = Text;
    if (from < 0 || to < from || to > oldText.Length ||
      oldText.Length - (to - from) + insert.Length != newText.Length)
    {
      return Create(newText);
    }

    var delta = insert.Length - (to - from);
    var removedHasBreak = to > from && oldText.AsSpan(from, to - from).IndexOfAny(LineBreakChars) >= 0;
    var insertedHasBreak = insert.Length > 0 && insert.AsSpan().IndexOfAny(LineBreakChars) >= 0;
    var precededByCr = from > 0 && oldText[from - 1] == '\r';

    if (!removedHasBreak && !insertedHasBreak && !precededByCr)
    {
      if (delta == 0)
      {
        return new(newText, lineStarts, splitLine, suffixDelta);
      }
      var nextSplit = FindLineIndex(from) + 1;
      if (nextSplit >= lineStarts.Length)
      {
        return new(newText, lineStarts, splitLine, suffixDelta);
      }
      if (suffixDelta == 0)
      {
        return new(newText, lineStarts, nextSplit, delta);
      }
      if (nextSplit == splitLine)
      {
        return new(newText, lineStarts, splitLine, suffixDelta + delta);
      }
      var flattened = new int[lineStarts.Length];
      Array.Copy(lineStarts, 0, flattened, 0, splitLine);
      for (var i = splitLine; i < lineStarts.Length; i += 1)
      {
        flattened[i] = lineStarts[i] + suffixDelta;
      }
      return new(newText, flattened, nextSplit, delta);
    }

    var scanFrom = precededByCr ? from - 1 : from;
    var oldScanTo = to < oldText.Length && oldText[to] == '\n' ? to + 1 : to;
    var newScanTo = from + insert.Length + (oldScanTo - to);

    var prefixCount = FindLineIndex(scanFrom) + 1;
    var suffixStart = FindLineIndex(oldScanTo) + 1;
    var suffixCount = lineStarts.Length - suffixStart;

    List<int>? middle = null;
    var newSpan = newText.AsSpan();
    var pos = scanFrom;
    while (pos < newScanTo)
    {
      var rel = newSpan.Slice(pos, newScanTo - pos).IndexOfAny(LineBreakChars);
      if (rel < 0)
      {
        break;
      }
      var offset = pos + rel;
      if (newSpan[offset] == '\r' && offset + 1 < newScanTo && newSpan[offset + 1] == '\n')
      {
        offset += 1;
      }
      pos = offset + 1;
      middle ??= new List<int>(4);
      middle.Add(pos);
    }

    var middleCount = middle?.Count ?? 0;
    var result = new int[prefixCount + middleCount + suffixCount];
    if (suffixDelta == 0 || prefixCount <= splitLine)
    {
      Array.Copy(lineStarts, 0, result, 0, prefixCount);
    }
    else
    {
      Array.Copy(lineStarts, 0, result, 0, splitLine);
      for (var i = splitLine; i < prefixCount; i += 1)
      {
        result[i] = lineStarts[i] + suffixDelta;
      }
    }

    if (middle is not null)
    {
      for (var i = 0; i < middleCount; i += 1)
      {
        result[prefixCount + i] = middle[i];
      }
    }

    var midEnd = prefixCount + middleCount;
    if (suffixCount == 0)
    {
      return new(newText, result, result.Length, 0);
    }

    if (suffixDelta == 0)
    {
      Array.Copy(lineStarts, suffixStart, result, midEnd, suffixCount);
      return new(newText, result, midEnd, delta);
    }

    if (suffixStart >= splitLine)
    {
      Array.Copy(lineStarts, suffixStart, result, midEnd, suffixCount);
      return new(newText, result, midEnd, suffixDelta + delta);
    }

    var unshiftedCount = splitLine - suffixStart;
    for (var i = 0; i < unshiftedCount; i += 1)
    {
      result[midEnd + i] = lineStarts[suffixStart + i] + delta;
    }
    var combinedDelta = suffixDelta + delta;
    for (var i = splitLine; i < lineStarts.Length; i += 1)
    {
      result[midEnd + (i - suffixStart)] = lineStarts[i] + combinedDelta;
    }
    return new(newText, result, result.Length, 0);
  }

  private int EffectiveLineStart(int index) =>
    index >= splitLine ? lineStarts[index] + suffixDelta : lineStarts[index];

  private int FindLineIndex(int offset)
  {
    int index;
    if (suffixDelta == 0 || splitLine >= lineStarts.Length || offset < lineStarts[splitLine] + suffixDelta)
    {
      index = Array.BinarySearch(lineStarts, 0, splitLine, offset);
    }
    else
    {
      index = Array.BinarySearch(lineStarts, splitLine, lineStarts.Length - splitLine, offset - suffixDelta);
    }
    return index < 0 ? ~index - 1 : index;
  }

  public FsusCodeEditorPosition GetPosition(int offset)
  {
    if (offset < 0 || offset > Text.Length)
    {
      throw new ArgumentOutOfRangeException(nameof(offset));
    }
    var index = FindLineIndex(offset);
    return new(offset, index + 1, offset - EffectiveLineStart(index) + 1);
  }

  public int GetOffset(int line, int column)
  {
    if (line < 1 || line > LineCount)
    {
      throw new ArgumentOutOfRangeException(nameof(line));
    }
    if (column < 1)
    {
      throw new ArgumentOutOfRangeException(nameof(column));
    }
    var lineStart = EffectiveLineStart(line - 1);
    var contentEnd = GetLineContentEnd(line);
    var offset = lineStart + column - 1;
    if (offset > contentEnd)
    {
      throw new ArgumentOutOfRangeException(nameof(column));
    }
    return offset;
  }

  public int GetLineStart(int line)
  {
    if (line < 1 || line > LineCount)
    {
      throw new ArgumentOutOfRangeException(nameof(line));
    }
    return EffectiveLineStart(line - 1);
  }

  public int GetLineEnd(int line)
  {
    if (line < 1 || line > LineCount)
    {
      throw new ArgumentOutOfRangeException(nameof(line));
    }
    return line == LineCount ? Text.Length : EffectiveLineStart(line);
  }

  public int GetLineContentEnd(int line)
  {
    var end = GetLineEnd(line);
    var start = GetLineStart(line);
    while (end > start && Text[end - 1] is '\r' or '\n')
    {
      end -= 1;
    }
    return end;
  }
}

internal static class FsusMarkdownSourceHighlighter
{
  private static readonly SearchValues<char> InlineSyntaxChars = SearchValues.Create("*`[");

  public static IReadOnlyList<FsusCodeEditorHighlightSpan> Highlight(
    string source,
    int from,
    int to)
  {
    ArgumentNullException.ThrowIfNull(source);
    if (from < 0 || to < from || to > source.Length)
    {
      throw new ArgumentOutOfRangeException(nameof(from));
    }

    var spans = new List<FsusCodeEditorHighlightSpan>();
    var lineStart = from;
    while (lineStart < to)
    {
      var lineEnd = source.IndexOf('\n', lineStart, to - lineStart);
      if (lineEnd < 0)
      {
        lineEnd = to;
      }
      HighlightLine(source, lineStart, lineEnd, spans);
      lineStart = Math.Min(to, lineEnd + 1);
    }
    if (from == to && source.Length == 0)
    {
      return [];
    }
    return spans;
  }

  public static FsusCodeEditorHighlightSpan[] HighlightSingleLine(
    string source,
    int start,
    int end,
    List<FsusCodeEditorHighlightSpan> scratch)
  {
    if (end <= start)
    {
      return [];
    }
    scratch.Clear();
    HighlightLine(source, start, end, scratch);
    return scratch.Count == 0 ? [] : scratch.ToArray();
  }

  private static void HighlightLine(
    string source,
    int start,
    int end,
    List<FsusCodeEditorHighlightSpan> spans)
  {
    var lineSpanStart = spans.Count;
    var cursor = start;
    var markerEnd = cursor;
    while (markerEnd < end && source[markerEnd] == '#')
    {
      markerEnd += 1;
    }
    if (markerEnd > cursor && markerEnd < end && char.IsWhiteSpace(source[markerEnd]))
    {
      spans.Add(new(cursor, markerEnd - cursor, FsusCodeEditorHighlightKind.Marker));
      var headingStart = markerEnd + 1;
      if (headingStart < end)
      {
        spans.Add(new(headingStart, end - headingStart, FsusCodeEditorHighlightKind.Heading));
      }
    }
    else if (end - start >= 2 &&
      source[start + 1] == ' ' &&
      source[start] is '-' or '*' or '>')
    {
      spans.Add(new(start, 1, FsusCodeEditorHighlightKind.Marker));
    }

    if (end > start && source.AsSpan(start, end - start).IndexOfAny(InlineSyntaxChars) >= 0)
    {
      HighlightDelimited(source, start, end, "**", FsusCodeEditorHighlightKind.Emphasis, spans);
      HighlightDelimited(source, start, end, "`", FsusCodeEditorHighlightKind.InlineCode, spans);
      HighlightLinks(source, start, end, spans);
    }

    var addedCount = spans.Count - lineSpanStart;
    if (addedCount > 1)
    {
      // Keep spans sorted by Start per line so presentation never needs to copy & sort.
      var sorted = true;
      for (var i = lineSpanStart + 1; i < spans.Count; i += 1)
      {
        if (spans[i].Start < spans[i - 1].Start)
        {
          sorted = false;
          break;
        }
      }
      if (!sorted)
      {
        spans.Sort(lineSpanStart, addedCount, StartComparer);
      }
    }
  }

  private static readonly IComparer<FsusCodeEditorHighlightSpan> StartComparer =
    Comparer<FsusCodeEditorHighlightSpan>.Create(static (a, b) => a.Start.CompareTo(b.Start));

  private static void HighlightDelimited(
    string source,
    int start,
    int end,
    string delimiter,
    FsusCodeEditorHighlightKind kind,
    List<FsusCodeEditorHighlightSpan> spans)
  {
    var cursor = start;
    while (cursor < end)
    {
      var opening = source.IndexOf(delimiter, cursor, end - cursor, StringComparison.Ordinal);
      if (opening < 0)
      {
        return;
      }
      var contentStart = opening + delimiter.Length;
      var closing = source.IndexOf(delimiter, contentStart, end - contentStart, StringComparison.Ordinal);
      if (closing < 0)
      {
        return;
      }
      spans.Add(new(opening, delimiter.Length, FsusCodeEditorHighlightKind.Marker));
      if (closing > contentStart)
      {
        spans.Add(new(contentStart, closing - contentStart, kind));
      }
      spans.Add(new(closing, delimiter.Length, FsusCodeEditorHighlightKind.Marker));
      cursor = closing + delimiter.Length;
    }
  }

  private static void HighlightLinks(
    string source,
    int start,
    int end,
    List<FsusCodeEditorHighlightSpan> spans)
  {
    var cursor = start;
    while (cursor < end)
    {
      var labelOpen = source.IndexOf('[', cursor, end - cursor);
      if (labelOpen < 0)
      {
        return;
      }
      var labelClose = source.IndexOf(']', labelOpen + 1, end - labelOpen - 1);
      if (labelClose < 0)
      {
        return;
      }
      if (labelClose + 1 >= end || source[labelClose + 1] != '(')
      {
        // Each opening bracket before this close has the same invalid suffix.
        cursor = labelClose + 1;
        continue;
      }
      var targetClose = source.IndexOf(')', labelClose + 2, end - labelClose - 2);
      if (targetClose < 0)
      {
        return;
      }
      spans.Add(new(labelOpen, 1, FsusCodeEditorHighlightKind.Marker));
      if (labelClose > labelOpen + 1)
      {
        spans.Add(new(labelOpen + 1, labelClose - labelOpen - 1, FsusCodeEditorHighlightKind.Link));
      }
      spans.Add(new(labelClose, 2, FsusCodeEditorHighlightKind.Marker));
      if (targetClose > labelClose + 2)
      {
        spans.Add(new(labelClose + 2, targetClose - labelClose - 2, FsusCodeEditorHighlightKind.Link));
      }
      spans.Add(new(targetClose, 1, FsusCodeEditorHighlightKind.Marker));
      cursor = targetClose + 1;
    }
  }
}
