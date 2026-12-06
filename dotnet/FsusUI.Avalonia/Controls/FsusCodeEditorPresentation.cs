using Avalonia;
using Avalonia.Controls;
using Avalonia.Media;
using Avalonia.Media.TextFormatting;
using Avalonia.Utilities;
using System.Globalization;

namespace FsusUI.Avalonia.Controls;

internal sealed class FsusCodeEditorPresentation : global::Avalonia.Controls.Primitives.TemplatedControl
{
  private const int OverscanLines = 8;
  private const int RealizedLineLimit = 200;

  private string text = string.Empty;
  private FsusCodeEditorDocumentMap map = FsusCodeEditorDocumentMap.Create(string.Empty);
  private FsusCodeEditorSelection selection = new(0, 0);
  private IReadOnlyList<FsusCodeEditorHighlightSpan> highlightSpans = [];
  private IReadOnlyList<FsusCodeEditorHighlightSpan> orderedHighlightSpans = [];
  private Vector scrollOffset;
  private bool wordWrap;
  private int tabWidth = 4;
  private bool showLineNumbers = true;
  private IBrush? accentBrush;
  private IBrush? mutedBrush;

  private readonly Dictionary<int, CachedLine> lineCache = new(RealizedLineLimit);
  private readonly Dictionary<int, TextLayout> lineNumberCache = new(RealizedLineLimit);
  private IBrush? lineNumberCacheBrush;
  private double cachedContentWidth = double.NaN;
  private int cachedGutterDigits = -1;
  private double cachedGutterWidth;
  private Pen? cachedCaretPen;
  private IBrush? cachedCaretForeground;

  public event EventHandler<FsusCodeEditorRealizedLinesChangedEventArgs>? RealizedLinesChanged;

  public int FirstRealizedLine { get; private set; } = 1;

  public int LastRealizedLine { get; private set; } = 1;

  public int RealizedLineCount => LastRealizedLine - FirstRealizedLine + 1;

  public void Update(
    string source,
    FsusCodeEditorDocumentMap documentMap,
    FsusCodeEditorSelection sourceSelection,
    IReadOnlyList<FsusCodeEditorHighlightSpan> spans,
    Vector offset,
    bool wraps,
    int spacesPerTab,
    bool lineNumbers,
    IBrush? accent,
    IBrush? muted)
  {
    var clampedTabWidth = Math.Clamp(spacesPerTab, 1, 16);
    var contentInvalidated =
      !ReferenceEquals(text, source) ||
      !ReferenceEquals(map, documentMap) ||
      wordWrap != wraps ||
      tabWidth != clampedTabWidth ||
      !ReferenceEquals(accentBrush, accent) ||
      !ReferenceEquals(mutedBrush, muted);
    var spansChanged = !ReferenceEquals(highlightSpans, spans);

    text = source;
    map = documentMap;
    selection = sourceSelection;
    highlightSpans = spans;
    scrollOffset = offset;
    wordWrap = wraps;
    tabWidth = clampedTabWidth;
    showLineNumbers = lineNumbers;
    accentBrush = accent;
    mutedBrush = muted;

    if (contentInvalidated)
    {
      ClearLineCache();
    }
    if (contentInvalidated || spansChanged)
    {
      if (IsSortedByStart(spans))
      {
        orderedHighlightSpans = spans;
      }
      else
      {
        var copy = new FsusCodeEditorHighlightSpan[spans.Count];
        for (var i = 0; i < spans.Count; i += 1) copy[i] = spans[i];
        Array.Sort(copy, static (a, b) => a.Start.CompareTo(b.Start));
        orderedHighlightSpans = copy;
      }
    }

    UpdateRealizedRange();
    if (!contentInvalidated && lineCache.Count > RealizedLineLimit * 2)
    {
      EvictDistantCachedLines();
    }
    InvalidateVisual();
  }

  protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
  {
    ClearLineCache();
    ClearLineNumberCache();
    base.OnDetachedFromVisualTree(e);
  }

  public override void Render(DrawingContext context)
  {
    base.Render(context);
    var foreground = Foreground ?? Brushes.Black;
    var typeface = new Typeface(FontFamily, FontStyle, FontWeight, FontStretch);
    var lineHeight = EffectiveLineHeight;
    var gutterWidth = showLineNumbers ? ResolveGutterWidth(typeface, foreground) : 0;
    var contentWidth = Math.Max(1, Bounds.Width - gutterWidth);
    if (wordWrap && (double.IsNaN(cachedContentWidth) || Math.Abs(cachedContentWidth - contentWidth) >= 0.5))
    {
      ClearLineCache();
      cachedContentWidth = contentWidth;
    }
    var y = (FirstRealizedLine - 1) * lineHeight - scrollOffset.Y;

    var spanCursor = 0;
    var spanCount = orderedHighlightSpans.Count;
    if (spanCount > 0 && FirstRealizedLine <= LastRealizedLine)
    {
      var firstStart = map.GetLineStart(FirstRealizedLine);
      // Binary search first span with Start >= firstStart (walk back briefly for any spanning overlap).
      var lo = 0;
      var hi = spanCount;
      while (lo < hi)
      {
        var mid = lo + ((hi - lo) >> 1);
        if (orderedHighlightSpans[mid].Start + orderedHighlightSpans[mid].Length <= firstStart)
        {
          lo = mid + 1;
        }
        else
        {
          hi = mid;
        }
      }
      spanCursor = lo;
    }

    using var clip = context.PushClip(new Rect(0, 0, Bounds.Width, Bounds.Height));
    for (var line = FirstRealizedLine; line <= LastRealizedLine; line += 1)
    {
      var start = map.GetLineStart(line);
      var end = map.GetLineContentEnd(line);

      if (!lineCache.TryGetValue(line, out var cached) || cached.Start != start || cached.End != end)
      {
        if (cached is not null)
        {
          cached.Layout.Dispose();
        }
        var raw = text.Substring(start, end - start);
        var expanded = ExpandTabs(raw, tabWidth);
        var overrides = BuildStyleOverrides(start, end, expanded, typeface, foreground, ref spanCursor);
        var layout = CreateLineLayout(expanded.Text, typeface, foreground, overrides, contentWidth);
        if (lineCache.Count >= RealizedLineLimit * 2)
        {
          EvictDistantCachedLines();
        }
        cached = new CachedLine(layout, expanded, start, end);
        lineCache[line] = cached;
      }
      else
      {
        while (spanCursor < spanCount &&
          orderedHighlightSpans[spanCursor].Start + orderedHighlightSpans[spanCursor].Length <= end)
        {
          spanCursor += 1;
        }
      }

      if (showLineNumbers)
      {
        DrawLineNumber(context, line, y, gutterWidth, typeface, mutedBrush ?? foreground);
      }
      DrawSelection(context, cached.Layout, cached.Expanded, start, end, y, gutterWidth);
      cached.Layout.Draw(context, new Point(gutterWidth - scrollOffset.X, y));
      DrawCaret(context, cached.Layout, cached.Expanded, start, end, y, gutterWidth, foreground);
      y += wordWrap ? Math.Max(lineHeight, cached.Layout.Height) : lineHeight;
    }
  }

  protected override Size MeasureOverride(Size availableSize) =>
    new(
      double.IsInfinity(availableSize.Width) ? 640 : Math.Max(1, availableSize.Width),
      double.IsInfinity(availableSize.Height) ? 320 : Math.Max(1, availableSize.Height));

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);
    if (change.Property == FontFamilyProperty ||
      change.Property == FontSizeProperty ||
      change.Property == FontStyleProperty ||
      change.Property == FontWeightProperty ||
      change.Property == FontStretchProperty ||
      change.Property == ForegroundProperty)
    {
      ClearLineCache();
      ClearLineNumberCache();
      cachedGutterDigits = -1;
      UpdateRealizedRange();
      InvalidateVisual();
    }
  }

  private readonly List<int> evictScratch = new(RealizedLineLimit);

  private void EvictDistantCachedLines()
  {
    var keepFirst = FirstRealizedLine - OverscanLines;
    var keepLast = LastRealizedLine + OverscanLines;
    evictScratch.Clear();
    foreach (var pair in lineCache)
    {
      if (pair.Key < keepFirst || pair.Key > keepLast)
      {
        evictScratch.Add(pair.Key);
      }
    }
    if (evictScratch.Count == 0)
    {
      ClearLineCache();
      return;
    }
    for (var i = 0; i < evictScratch.Count; i += 1)
    {
      var key = evictScratch[i];
      if (lineCache.Remove(key, out var entry))
      {
        entry.Layout.Dispose();
      }
    }
  }

  private void ClearLineCache()
  {
    foreach (var entry in lineCache.Values)
    {
      entry.Layout.Dispose();
    }
    lineCache.Clear();
    cachedContentWidth = double.NaN;
  }

  private void ClearLineNumberCache()
  {
    foreach (var entry in lineNumberCache.Values)
    {
      entry.Dispose();
    }
    lineNumberCache.Clear();
    lineNumberCacheBrush = null;
  }

  private static bool IsSortedByStart(IReadOnlyList<FsusCodeEditorHighlightSpan> spans)
  {
    for (var i = 1; i < spans.Count; i += 1)
    {
      if (spans[i].Start < spans[i - 1].Start)
      {
        return false;
      }
    }
    return true;
  }

  private double EffectiveLineHeight => Math.Max(FontSize * 1.5, 1);

  private void UpdateRealizedRange()
  {
    var lineHeight = EffectiveLineHeight;
    var first = Math.Max(1, (int)Math.Floor(scrollOffset.Y / lineHeight) + 1 - OverscanLines);
    var visible = Math.Max(1, (int)Math.Ceiling(Math.Max(Bounds.Height, 320) / lineHeight));
    var last = Math.Min(map.LineCount, first + Math.Min(RealizedLineLimit, visible + OverscanLines * 2) - 1);
    if (first > map.LineCount)
    {
      first = Math.Max(1, map.LineCount - Math.Min(RealizedLineLimit, visible) + 1);
      last = map.LineCount;
    }
    if (first == FirstRealizedLine && last == LastRealizedLine)
    {
      return;
    }
    FirstRealizedLine = first;
    LastRealizedLine = Math.Max(first, last);
    RealizedLinesChanged?.Invoke(
      this,
      new(FirstRealizedLine, LastRealizedLine, RealizedLineLimit));
  }

  private IReadOnlyList<ValueSpan<TextRunProperties>> BuildStyleOverrides(
    int lineStart,
    int lineEnd,
    ExpandedLine expanded,
    Typeface baseTypeface,
    IBrush foreground,
    ref int spanCursor)
  {
    var count = orderedHighlightSpans.Count;
    if (count == 0)
    {
      return Array.Empty<ValueSpan<TextRunProperties>>();
    }

    List<ValueSpan<TextRunProperties>>? overrides = null;
    while (spanCursor < count && orderedHighlightSpans[spanCursor].Start + orderedHighlightSpans[spanCursor].Length <= lineStart)
    {
      spanCursor += 1;
    }
    for (var i = spanCursor; i < count; i += 1)
    {
      var span = orderedHighlightSpans[i];
      if (span.Start >= lineEnd)
      {
        break;
      }
      AppendHighlightOverride(span, lineStart, lineEnd, expanded, baseTypeface, foreground, ref overrides);
    }
    return (IReadOnlyList<ValueSpan<TextRunProperties>>?)overrides ?? Array.Empty<ValueSpan<TextRunProperties>>();
  }

  private void AppendHighlightOverride(
    FsusCodeEditorHighlightSpan span,
    int lineStart,
    int lineEnd,
    ExpandedLine expanded,
    Typeface baseTypeface,
    IBrush foreground,
    ref List<ValueSpan<TextRunProperties>>? overrides)
  {
    var spanEnd = span.Start + span.Length;
    var intersectionStart = Math.Max(lineStart, span.Start);
    var intersectionEnd = Math.Min(lineEnd, spanEnd);
    if (intersectionEnd <= intersectionStart)
    {
      return;
    }
    var visualStart = expanded.RawToVisual(intersectionStart - lineStart);
    var visualEnd = expanded.RawToVisual(intersectionEnd - lineStart);
    var brush = span.Kind switch
    {
      FsusCodeEditorHighlightKind.Marker => mutedBrush ?? foreground,
      FsusCodeEditorHighlightKind.Link => accentBrush ?? foreground,
      _ => foreground,
    };
    var typeface = span.Kind switch
    {
      FsusCodeEditorHighlightKind.Heading or FsusCodeEditorHighlightKind.Emphasis =>
        new Typeface(FontFamily, FontStyle, FontWeight.SemiBold, FontStretch),
      FsusCodeEditorHighlightKind.InlineCode =>
        new Typeface(FontFamily, FontStyle, FontWeight.Medium, FontStretch),
      _ => baseTypeface,
    };
    overrides ??= new List<ValueSpan<TextRunProperties>>(4);
    overrides.Add(new(
      visualStart,
      visualEnd - visualStart,
      new GenericTextRunProperties(
        typeface,
        FontSize,
        foregroundBrush: brush,
        fontFeatures: FontFeatures)));
  }

  private TextLayout CreateLineLayout(
    string line,
    Typeface typeface,
    IBrush foreground,
    IReadOnlyList<ValueSpan<TextRunProperties>> overrides,
    double contentWidth) =>
    new(
      line.Length == 0 ? " " : line,
      typeface,
      FontSize,
      foreground,
      TextAlignment.Left,
      wordWrap ? TextWrapping.Wrap : TextWrapping.NoWrap,
      TextTrimming.None,
      null,
      FlowDirection,
      wordWrap ? contentWidth : double.PositiveInfinity,
      double.PositiveInfinity,
      EffectiveLineHeight,
      0,
      0,
      FontFeatures,
      overrides);

  private double ResolveGutterWidth(Typeface typeface, IBrush foreground)
  {
    var lineCount = map.LineCount;
    var digits = lineCount < 100 ? 2 : (int)Math.Floor(Math.Log10(lineCount)) + 1;
    if (digits == cachedGutterDigits)
    {
      return cachedGutterWidth;
    }
    using var layout = new TextLayout(
      new string('0', digits),
      typeface,
      FontSize,
      foreground);
    cachedGutterDigits = digits;
    cachedGutterWidth = Math.Ceiling(layout.WidthIncludingTrailingWhitespace + FontSize * 1.5);
    return cachedGutterWidth;
  }

  private void DrawLineNumber(
    DrawingContext context,
    int line,
    double y,
    double gutterWidth,
    Typeface typeface,
    IBrush brush)
  {
    if (!ReferenceEquals(lineNumberCacheBrush, brush))
    {
      ClearLineNumberCache();
      lineNumberCacheBrush = brush;
    }
    if (!lineNumberCache.TryGetValue(line, out var layout))
    {
      if (lineNumberCache.Count >= RealizedLineLimit * 2)
      {
        ClearLineNumberCache();
        lineNumberCacheBrush = brush;
      }
      layout = new TextLayout(
        line.ToString(CultureInfo.InvariantCulture),
        typeface,
        FontSize,
        brush);
      lineNumberCache[line] = layout;
    }
    layout.Draw(
      context,
      new Point(
        Math.Max(0, gutterWidth - layout.WidthIncludingTrailingWhitespace - FontSize * 0.75),
        y));
  }

  private void DrawSelection(
    DrawingContext context,
    TextLayout layout,
    ExpandedLine expanded,
    int lineStart,
    int lineEnd,
    double y,
    double gutterWidth)
  {
    var start = Math.Max(lineStart, selection.Start);
    var end = Math.Min(lineEnd, selection.End);
    if (end <= start)
    {
      return;
    }
    var localStart = expanded.RawToVisual(start - lineStart);
    var localEnd = expanded.RawToVisual(end - lineStart);
    var brush = accentBrush ?? Brushes.DodgerBlue;
    using var opacity = context.PushOpacity(0.22);
    foreach (var rectangle in layout.HitTestTextRange(localStart, localEnd - localStart))
    {
      context.FillRectangle(
        brush,
        new Rect(
          gutterWidth - scrollOffset.X + rectangle.Left,
          y + rectangle.Top,
          Math.Max(1, rectangle.Width),
          Math.Max(EffectiveLineHeight, rectangle.Height)));
    }
  }

  private void DrawCaret(
    DrawingContext context,
    TextLayout layout,
    ExpandedLine expanded,
    int lineStart,
    int lineEnd,
    double y,
    double gutterWidth,
    IBrush foreground)
  {
    if (!selection.IsCollapsed || selection.End < lineStart || selection.End > lineEnd)
    {
      return;
    }
    var local = expanded.RawToVisual(selection.End - lineStart);
    var rectangle = layout.HitTestTextPosition(local);
    if (cachedCaretPen is null || !ReferenceEquals(cachedCaretForeground, foreground))
    {
      cachedCaretForeground = foreground;
      cachedCaretPen = new Pen(foreground, 1);
    }
    context.DrawLine(
      cachedCaretPen,
      new Point(gutterWidth - scrollOffset.X + rectangle.Left, y + rectangle.Top),
      new Point(gutterWidth - scrollOffset.X + rectangle.Left, y + rectangle.Bottom));
  }

  private static ExpandedLine ExpandTabs(string raw, int spacesPerTab)
  {
    if (raw.IndexOf('\t') < 0)
    {
      return new(raw, null);
    }
    var output = new System.Text.StringBuilder(raw.Length + 8);
    var positions = new int[raw.Length + 1];
    var column = 0;
    for (var index = 0; index < raw.Length; index += 1)
    {
      positions[index] = output.Length;
      if (raw[index] == '\t')
      {
        var count = spacesPerTab - column % spacesPerTab;
        output.Append(' ', count);
        column += count;
      }
      else
      {
        output.Append(raw[index]);
        column += 1;
      }
    }
    positions[raw.Length] = output.Length;
    return new(output.ToString(), positions);
  }

  private readonly record struct ExpandedLine(string Text, int[]? Positions)
  {
    public int RawToVisual(int rawOffset) =>
      Positions is null
        ? Math.Clamp(rawOffset, 0, Text.Length)
        : Positions[Math.Clamp(rawOffset, 0, Positions.Length - 1)];
  }

  private sealed class CachedLine(TextLayout layout, ExpandedLine expanded, int start, int end)
  {
    public TextLayout Layout { get; } = layout;
    public ExpandedLine Expanded { get; } = expanded;
    public int Start { get; } = start;
    public int End { get; } = end;
  }
}

internal sealed class FsusCodeEditorRealizedLinesChangedEventArgs(
  int firstLine,
  int lastLine,
  int limit) : EventArgs
{
  public int FirstLine { get; } = firstLine;

  public int LastLine { get; } = lastLine;

  public int Limit { get; } = limit;
}
