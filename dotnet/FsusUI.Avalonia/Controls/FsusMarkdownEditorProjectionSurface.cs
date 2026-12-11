using System.Globalization;
using System.Text;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Media;
using Avalonia.Media.Immutable;
using Avalonia.Media.TextFormatting;
using Avalonia.Utilities;

namespace FsusUI.Avalonia.Controls;

internal sealed class FsusMarkdownEditorProjectionView : global::Avalonia.Controls.Primitives.TemplatedControl
{
  private const int VirtualizationCharacterThreshold = 100_000;
  private const int VirtualizationLineThreshold = 3_000;
  private const int VirtualizationOverscanLines = 12;
  private static readonly IBrush SelectionBrush = new ImmutableSolidColorBrush(Color.FromArgb(72, 66, 133, 244));

  private TextLayout? layout;
  private Pen? cachedCaretPen;
  private IBrush? cachedCaretForeground;
  private string text = string.Empty;
  private string layoutText = string.Empty;
  private readonly List<int> lineStarts = [0];
  private readonly List<double> lineTops = [0, 0];
  private int layoutStart;
  private int layoutEnd;
  private int layoutStartLine;
  private int layoutEndLine;
  private double layoutOriginY;
  private double viewportOffsetY;
  private double viewportHeight = 640;
  private double lineMetricsWidth = double.NaN;
  private int fullIndexBuildCount;
  private int incrementalIndexUpdateCount;
  private FsusMarkdownProjectionMap? map;
  private IReadOnlyList<FsusMarkdownProjectionSpan>? spans;
  private bool themeBrushesCached;
  private IBrush? cachedAccentBrush;
  private IBrush? cachedSearchQuietBrush;
  private IBrush? cachedMutedTextBrush;
  private IBrush? cachedCodeBackgroundBrush;
  private double[] layoutLineTops = [];
  private int[] layoutLineEnds = [];
  private IReadOnlyList<ValueSpan<TextRunProperties>>? styleOverrides;
  private IReadOnlyList<ProseDecoration>? decorations;
  private FsusMarkdownEditorSelection selection = new(0, 0);
  private IReadOnlyList<FsusMarkdownSearchMatch> searchMatches = [];
  private int currentSearchIndex = -1;
  private IReadOnlyList<FsusMarkdownSourceRange> focusActiveRanges = [];
  private IReadOnlyList<FsusMarkdownSourceRange> focusExemptRanges = [];
  private bool focusPresentationEnabled;

  internal FsusMarkdownViewportDiagnostics ViewportDiagnostics => new(
    IsVirtualized,
    lineStarts.Count,
    Math.Max(0, layoutEndLine - layoutStartLine),
    layout?.TextLines.Count ?? 0,
    Math.Max(0, layoutEnd - layoutStart),
    layout is null ? 0 : 1,
    lineTops.Count == 0 ? 0 : lineTops[^1],
    fullIndexBuildCount,
    incrementalIndexUpdateCount);

  internal FsusMarkdownSourceRange VisibleSourceRange
  {
    get
    {
      EnsureLayout(Math.Max(Bounds.Width, 1));
      if (map is null || layout is null)
      {
        return new(0, 0);
      }
      if (!IsVirtualized)
      {
        var first = text.Length;
        var last = text.Length;
        var lineTop = 0d;
        var foundFirst = false;
        foreach (var line in layout.TextLines)
        {
          var lineBottom = lineTop + line.Height;
          if (!foundFirst && lineBottom >= viewportOffsetY)
          {
            first = Math.Max(0, line.FirstTextSourceIndex);
            foundFirst = true;
          }
          if (lineTop <= viewportOffsetY + viewportHeight)
          {
            last = Math.Min(
              text.Length,
              line.FirstTextSourceIndex + line.Length);
          }
          else
          {
            break;
          }
          lineTop = lineBottom;
        }
        return new(
          map.VisualToSource(first, -1),
          map.VisualToSource(last, 1));
      }
      return new(
        map.VisualToSource(Math.Clamp(layoutStart, 0, text.Length), -1),
        map.VisualToSource(Math.Clamp(layoutEnd, 0, text.Length), 1));
    }
  }

  private bool IsVirtualized =>
    text.Length >= VirtualizationCharacterThreshold ||
    lineStarts.Count >= VirtualizationLineThreshold;

  public void Update(
    string displayText,
    FsusMarkdownProjectionMap? projectionMap,
    FsusMarkdownEditorSelection sourceSelection,
    IReadOnlyList<FsusMarkdownProjectionSpan>? projectionSpans,
    int editFrom = -1,
    int editTo = -1,
    int editInsertLength = -1)
  {
    var previousText = text;
    var textChanged = !string.Equals(previousText, displayText, StringComparison.Ordinal);
    var presentationChanged =
      textChanged ||
      !ReferenceEquals(map, projectionMap) ||
      !ReferenceEquals(spans, projectionSpans);
    text = displayText;
    map = projectionMap;
    spans = projectionSpans;
    selection = sourceSelection;
    if (presentationChanged)
    {
      var metricsUpdatedInPlace = false;
      if (textChanged)
      {
        metricsUpdatedInPlace = UpdateLineIndex(previousText, displayText, editFrom, editTo, editInsertLength);
      }
      styleOverrides = null;
      decorations = null;
      DisposeLayout();
      if (!metricsUpdatedInPlace)
      {
        lineMetricsWidth = double.NaN;
      }
      InvalidateMeasure();
    }
    InvalidateVisual();
  }

  public bool UpdateViewport(double offsetY, double height)
  {
    var nextOffset = Math.Max(0, offsetY);
    var nextHeight = Math.Max(FontSize * 1.5, height);
    if (Math.Abs(viewportOffsetY - nextOffset) < 0.5 &&
      Math.Abs(viewportHeight - nextHeight) < 0.5)
    {
      return false;
    }
    viewportOffsetY = nextOffset;
    viewportHeight = nextHeight;
    if (IsVirtualized)
    {
      var stillCovered = false;
      if (layout is not null && lineStarts.Count > 0 && lineTops.Count == lineStarts.Count + 1)
      {
        var firstVisibleLine = Math.Clamp(
          FindLineForY(viewportOffsetY),
          0,
          Math.Max(0, lineStarts.Count - 1));
        var lastVisibleLine = Math.Clamp(
          FindLineForY(viewportOffsetY + viewportHeight) + 1,
          firstVisibleLine,
          lineStarts.Count);
        stillCovered = firstVisibleLine >= layoutStartLine && lastVisibleLine <= layoutEndLine;
      }
      if (!stillCovered)
      {
        DisposeLayout();
      }
      InvalidateVisual();
    }
    return true;
  }

  public void ReleaseRetainedState()
  {
    DisposeLayout();
    layoutText = string.Empty;
    styleOverrides = null;
    decorations = null;
    layoutStart = 0;
    layoutEnd = 0;
    layoutStartLine = 0;
    layoutEndLine = 0;
    lineMetricsWidth = double.NaN;
  }

  private void DisposeLayout()
  {
    layout?.Dispose();
    layout = null;
    layoutLineTops = [];
    layoutLineEnds = [];
  }

  public void UpdateAdjacent(
    IReadOnlyList<FsusMarkdownSearchMatch> matches,
    int currentMatchIndex,
    IReadOnlyList<FsusMarkdownSourceRange> activeRanges,
    IReadOnlyList<FsusMarkdownSourceRange> exemptRanges,
    bool focusEnabled)
  {
    var sameMatches = ReferenceEquals(searchMatches, matches) ||
      (searchMatches.Count == 0 && matches.Count == 0);
    var sameFocus = focusPresentationEnabled == focusEnabled &&
      (!focusEnabled ||
        ((ReferenceEquals(focusActiveRanges, activeRanges) ||
          (focusActiveRanges.Count == 0 && activeRanges.Count == 0)) &&
         (ReferenceEquals(focusExemptRanges, exemptRanges) ||
          (focusExemptRanges.Count == 0 && exemptRanges.Count == 0))));
    if (sameMatches && currentSearchIndex == currentMatchIndex && sameFocus)
    {
      return;
    }
    searchMatches = matches;
    currentSearchIndex = currentMatchIndex;
    focusActiveRanges = activeRanges;
    focusExemptRanges = exemptRanges;
    focusPresentationEnabled = focusEnabled;
    InvalidateVisual();
  }

  public int HitTestSource(Point point)
  {
    EnsureLayout(Math.Max(Bounds.Width, 1));
    if (layout is null || map is null || layoutText.Length == 0)
    {
      return 0;
    }
    var localPoint = point.WithY(point.Y - layoutOriginY);
    var hit = layout.HitTestPoint(localPoint);
    var bestOffset = Math.Clamp(
      hit.TextPosition + (hit.IsTrailing ? 1 : 0),
      0,
      layoutText.Length);
    return map.VisualToSource(layoutStart + bestOffset, 1);
  }

  internal int GetSourceLineAnchor(double visualY)
  {
    if (visualY <= 0)
    {
      return map?.VisualToSource(0, 1) ?? 0;
    }
    if (IsVirtualized)
    {
      EnsureLineMetrics(Math.Max(Bounds.Width, 1));
      var line = FindLineForY(visualY);
      return map?.VisualToSource(lineStarts[line], 1) ?? 0;
    }
    EnsureLayout(Math.Max(Bounds.Width, 1));
    if (layout is null || map is null || layout.TextLines.Count == 0)
    {
      return 0;
    }

    var target = visualY;
    var lineTop = 0d;
    var lines = layout.TextLines;
    for (var i = 0; i < lines.Count; i += 1)
    {
      var line = lines[i];
      if (target < lineTop + line.Height)
      {
        return map.VisualToSource(
          Math.Clamp(line.FirstTextSourceIndex, 0, text.Length),
          1);
      }
      lineTop += line.Height;
    }

    return map.VisualToSource(text.Length, 1);
  }

  internal double GetVisualLineTopForSource(int sourceOffset)
  {
    if (map is null)
    {
      return 0;
    }
    var visualOffset = map.SourceToVisual(sourceOffset, -1);
    if (visualOffset <= 0)
    {
      return 0;
    }
    if (IsVirtualized)
    {
      EnsureLineMetrics(Math.Max(Bounds.Width, 1));
      return lineTops[FindLineIndex(visualOffset)];
    }
    EnsureLayout(Math.Max(Bounds.Width, 1));
    if (layout is null)
    {
      return 0;
    }
    return Math.Max(
      0,
      layout.HitTestTextPosition(Math.Clamp(visualOffset, 0, text.Length)).Top);
  }

  protected override Size MeasureOverride(Size availableSize)
  {
    EnsureLayout(double.IsInfinity(availableSize.Width) ? 640 : Math.Max(availableSize.Width, 1));
    if (layout is null)
    {
      return new Size(0, EstimatedLineHeight);
    }
    var height = IsVirtualized
      ? Math.Max(EstimatedLineHeight, lineTops[^1])
      : Math.Max(layout.Height, EstimatedLineHeight);
    return new Size(layout.WidthIncludingTrailingWhitespace, height);
  }

  public override void Render(DrawingContext context)
  {
    base.Render(context);
    EnsureLayout(Math.Max(Bounds.Width, 1));
    if (layout is null)
    {
      return;
    }

    var globalVisualStart = map?.SourceToVisual(selection.Start, -1) ?? 0;
    var globalVisualEnd = map?.SourceToVisual(selection.End, 1) ?? globalVisualStart;
    using var translated = context.PushTransform(
      Matrix.CreateTranslation(0, layoutOriginY));
    var visualStart = Math.Clamp(
      globalVisualStart - layoutStart,
      0,
      layoutText.Length);
    var visualEnd = Math.Clamp(
      globalVisualEnd - layoutStart,
      0,
      layoutText.Length);
    DrawSearchHighlights(context, layout);
    if (visualEnd > visualStart &&
      globalVisualEnd > layoutStart &&
      globalVisualStart < layoutEnd)
    {
      var minHeight = FontSize * 1.2;
      foreach (var rectangle in layout.HitTestTextRange(visualStart, visualEnd - visualStart))
      {
        context.FillRectangle(
          SelectionBrush,
          new Rect(
            rectangle.Left,
            rectangle.Top,
            Math.Max(1, rectangle.Width),
            Math.Max(rectangle.Height, minHeight)));
      }
    }
    DrawProjectionText(context, layout);
    if (globalVisualStart == globalVisualEnd &&
      globalVisualStart >= layoutStart &&
      globalVisualStart <= layoutEnd)
    {
      var caret = layout.HitTestTextPosition(visualStart);
      var fg = Foreground ?? Brushes.Black;
      if (cachedCaretPen is null || !ReferenceEquals(cachedCaretForeground, fg))
      {
        cachedCaretForeground = fg;
        cachedCaretPen = new Pen(fg, 1);
      }
      context.DrawLine(
        cachedCaretPen,
        new Point(caret.Left, caret.Top),
        new Point(caret.Left, caret.Bottom));
    }
  }

  private void DrawSearchHighlights(DrawingContext context, TextLayout textLayout)
  {
    if (map is null || searchMatches.Count == 0)
    {
      return;
    }
    EnsureThemeBrushes();
    var accent = cachedAccentBrush ?? Brushes.DodgerBlue;
    var quiet = cachedSearchQuietBrush ?? accent;
    var windowSourceStart = map.VisualToSource(Math.Clamp(layoutStart, 0, text.Length), -1);
    var windowSourceEnd = map.VisualToSource(Math.Clamp(layoutEnd, 0, text.Length), 1);

    // Binary search first search match whose SourceRange.End > windowSourceStart.
    var firstMatch = 0;
    var hiMatch = searchMatches.Count;
    while (firstMatch < hiMatch)
    {
      var mid = firstMatch + ((hiMatch - firstMatch) >> 1);
      if (searchMatches[mid].SourceRange.End <= windowSourceStart)
      {
        firstMatch = mid + 1;
      }
      else
      {
        hiMatch = mid;
      }
    }

    for (var index = firstMatch; index < searchMatches.Count; index += 1)
    {
      var range = searchMatches[index].SourceRange;
      if (range.Start >= windowSourceEnd)
      {
        break;
      }
      var start = Math.Clamp(
        map.SourceToVisual(range.Start, -1) - layoutStart,
        0,
        layoutText.Length);
      var end = Math.Clamp(
        map.SourceToVisual(range.End, 1) - layoutStart,
        0,
        layoutText.Length);
      if (end <= start)
      {
        continue;
      }
      using var opacity = context.PushOpacity(index == currentSearchIndex ? 0.32 : 0.18);
      foreach (var rectangle in textLayout.HitTestTextRange(start, end - start))
      {
        context.FillRectangle(
          index == currentSearchIndex ? accent : quiet,
          new Rect(
            rectangle.Left,
            rectangle.Top,
            Math.Max(1, rectangle.Width),
            Math.Max(rectangle.Height, FontSize * 1.2)));
      }
    }
  }

  private void DrawProjectionText(DrawingContext context, TextLayout textLayout)
  {
    if (!focusPresentationEnabled ||
      map is null ||
      focusActiveRanges.Count + focusExemptRanges.Count == 0)
    {
      DrawDecorations(context, textLayout);
      textLayout.Draw(context, default);
      return;
    }

    // Match the public Web Focus presentation contract without introducing an
    // Avalonia-only opacity or changing layout metrics.
    using (context.PushOpacity(0.72))
    {
      DrawDecorations(context, textLayout);
      textLayout.Draw(context, default);
    }
    DrawFocusRanges(context, textLayout, focusActiveRanges);
    DrawFocusRanges(context, textLayout, focusExemptRanges);
  }

  private void DrawFocusRanges(
    DrawingContext context,
    TextLayout textLayout,
    IReadOnlyList<FsusMarkdownSourceRange> ranges)
  {
    if (map is null || ranges.Count == 0)
    {
      return;
    }
    var windowSourceStart = map.VisualToSource(Math.Clamp(layoutStart, 0, text.Length), -1);
    var windowSourceEnd = map.VisualToSource(Math.Clamp(layoutEnd, 0, text.Length), 1);
    var firstRange = 0;
    var hiRange = ranges.Count;
    while (firstRange < hiRange)
    {
      var mid = firstRange + ((hiRange - firstRange) >> 1);
      if (ranges[mid].End <= windowSourceStart)
      {
        firstRange = mid + 1;
      }
      else
      {
        hiRange = mid;
      }
    }
    for (var i = firstRange; i < ranges.Count; i += 1)
    {
      var range = ranges[i];
      if (range.Start >= windowSourceEnd)
      {
        break;
      }
      var start = Math.Clamp(
        map.SourceToVisual(range.Start, -1) - layoutStart,
        0,
        layoutText.Length);
      var end = Math.Clamp(
        map.SourceToVisual(range.End, 1) - layoutStart,
        0,
        layoutText.Length);
      if (end <= start)
      {
        continue;
      }
      foreach (var rectangle in textLayout.HitTestTextRange(start, end - start))
      {
        using var clip = context.PushClip(new Rect(
          rectangle.Left,
          rectangle.Top,
          Math.Max(1, rectangle.Width),
          Math.Max(rectangle.Height, FontSize * 1.2)));
        DrawDecorations(context, textLayout);
        textLayout.Draw(context, default);
      }
    }
  }

  private void DrawDecorations(DrawingContext context, TextLayout textLayout)
  {
    if (decorations is null)
    {
      return;
    }
    var lineTopsArr = layoutLineTops;
    var lineEndsArr = layoutLineEnds;
    for (var i = 0; i < decorations.Count; i += 1)
    {
      decorations[i].Draw(context, textLayout, lineTopsArr, lineEndsArr);
    }
  }

  protected override void OnAttachedToVisualTree(VisualTreeAttachmentEventArgs e)
  {
    base.OnAttachedToVisualTree(e);
    themeBrushesCached = false;
    ActualThemeVariantChanged += OnThemeVariantChanged;
  }

  protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
  {
    ActualThemeVariantChanged -= OnThemeVariantChanged;
    themeBrushesCached = false;
    base.OnDetachedFromVisualTree(e);
  }

  private void OnThemeVariantChanged(object? sender, EventArgs e)
  {
    themeBrushesCached = false;
    styleOverrides = null;
    decorations = null;
    DisposeLayout();
    InvalidateVisual();
  }

  private void EnsureThemeBrushes()
  {
    if (themeBrushesCached)
    {
      return;
    }
    cachedAccentBrush = ResolveBrush("FsusColorActionPrimaryBrush");
    cachedSearchQuietBrush = ResolveBrush("FsusComponentStateSurfaceEmphasisBackgroundBrush");
    cachedMutedTextBrush = ResolveBrush("FsusThemeMutedTextBrush");
    cachedCodeBackgroundBrush = ResolveBrush("FsusThemeSurfaceRaisedBrush");
    themeBrushesCached = true;
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);
    if (change.Property == FontFamilyProperty ||
      change.Property == FontSizeProperty ||
      change.Property == FontStyleProperty ||
      change.Property == FontWeightProperty ||
      change.Property == FontStretchProperty ||
      change.Property == FontFeaturesProperty ||
      change.Property == ForegroundProperty)
    {
      styleOverrides = null;
      decorations = null;
      DisposeLayout();
      lineMetricsWidth = double.NaN;
      InvalidateMeasure();
      InvalidateVisual();
    }
  }

  private void EnsureLayout(double width)
  {
    if (layout is not null && Math.Abs(layout.MaxWidth - width) < 0.5)
    {
      return;
    }
    EnsureLineMetrics(width);
    ResolveLayoutWindow();
    BuildProsePresentation(layoutStart, layoutEnd);
    DisposeLayout();
    layout = new TextLayout(
      layoutText,
      new Typeface(FontFamily, FontStyle, FontWeight, FontStretch),
      FontSize,
      Foreground ?? Brushes.Black,
      TextAlignment.Left,
      TextWrapping.Wrap,
      TextTrimming.None,
      null,
      FlowDirection,
      width,
      double.PositiveInfinity,
      double.NaN,
      0,
      0,
      FontFeatures,
      styleOverrides,
      null);
    var tlCount = layout.TextLines.Count;
    if (tlCount > 0)
    {
      layoutLineTops = new double[tlCount];
      layoutLineEnds = new int[tlCount];
      var top = 0d;
      for (var i = 0; i < tlCount; i += 1)
      {
        var tl = layout.TextLines[i];
        layoutLineTops[i] = top;
        layoutLineEnds[i] = tl.FirstTextSourceIndex + tl.Length;
        top += tl.Height;
      }
    }
  }

  private double EstimatedLineHeight => Math.Max(1, FontSize * 1.5);

  private void ResolveLayoutWindow()
  {
    if (!IsVirtualized)
    {
      layoutStart = 0;
      layoutEnd = text.Length;
      layoutStartLine = 0;
      layoutEndLine = lineStarts.Count;
      layoutOriginY = 0;
      layoutText = text;
      return;
    }

    var firstVisibleLine = Math.Clamp(
      FindLineForY(viewportOffsetY),
      0,
      Math.Max(0, lineStarts.Count - 1));
    var lastVisibleLine = Math.Clamp(
      FindLineForY(viewportOffsetY + viewportHeight) + 1,
      firstVisibleLine,
      lineStarts.Count);
    layoutStartLine = Math.Max(0, firstVisibleLine - VirtualizationOverscanLines);
    layoutEndLine = Math.Min(
      lineStarts.Count,
      lastVisibleLine + VirtualizationOverscanLines);
    layoutStart = lineStarts[layoutStartLine];
    layoutEnd = layoutEndLine < lineStarts.Count
      ? lineStarts[layoutEndLine]
      : text.Length;
    layoutOriginY = lineTops[layoutStartLine];
    layoutText = text[layoutStart..layoutEnd];
  }

  /// <summary>
  /// Resolves the fsus-prose-equivalent presentation for the committed
  /// projection spans: typography runs per SemanticKind plus the quote and
  /// list decorations. Presentation is theme-driven; every value resolves
  /// through a theme resource with a light/dark-safe fallback.
  /// </summary>
  private void BuildProsePresentation(int windowStart, int windowEnd)
  {
    styleOverrides = null;
    decorations = null;
    if (map is null || spans is null || spans.Count == 0 || text.Length == 0)
    {
      return;
    }

    var runs = new List<ValueSpan<TextRunProperties>>();
    var decorationsToDraw = new List<ProseDecoration>();
    EnsureThemeBrushes();
    IBrush? linkBrush = cachedAccentBrush;
    IBrush? quietBrush = cachedMutedTextBrush;
    IBrush? codeBackgroundBrush = cachedCodeBackgroundBrush;
    var baseForeground = Foreground ?? Brushes.Black;
    var baseTypeface = new Typeface(FontFamily, FontStyle, FontWeight, FontStretch);
    var boldTypeface = new Typeface(FontFamily, FontStyle, FontWeight.Bold, FontStretch);
    var monospace = new Typeface("monospace");
    ProseTextRunProperties? strongProps = null;
    ProseTextRunProperties? codeProps = null;
    ProseTextRunProperties? linkProps = null;
    ProseTextRunProperties? quoteProps = null;
    ProseTextRunProperties? h1Props = null;
    ProseTextRunProperties? h2Props = null;
    ProseTextRunProperties? h3Props = null;
    ProseTextRunProperties? h4Props = null;

    // Binary search visible span window by source coordinates (spans are strictly ordered by SourceRange).
    var windowSourceStart = map.VisualToSource(Math.Clamp(windowStart, 0, text.Length), -1);
    var windowSourceEnd = map.VisualToSource(Math.Clamp(windowEnd, 0, text.Length), 1);
    var firstSpan = 0;
    var hiSpan = spans.Count;
    while (firstSpan < hiSpan)
    {
      var mid = firstSpan + ((hiSpan - firstSpan) >> 1);
      if (spans[mid].SourceRange.End <= windowSourceStart)
      {
        firstSpan = mid + 1;
      }
      else
      {
        hiSpan = mid;
      }
    }

    for (var i = firstSpan; i < spans.Count; i += 1)
    {
      var span = spans[i];
      if (span.SourceRange.Start > windowSourceEnd)
      {
        break;
      }
      if (span.Kind == FsusMarkdownProjectionSpanKind.HiddenMarker ||
        span.Kind == FsusMarkdownProjectionSpanKind.SourceFallback ||
        span.SemanticKind is null)
      {
        continue;
      }
      var visualStart = map.SourceToVisual(span.SourceRange.Start, -1);
      var visualEnd = map.SourceToVisual(span.SourceRange.End, 1);
      if (visualEnd <= visualStart)
      {
        continue;
      }
      visualStart = Math.Clamp(visualStart, windowStart, windowEnd) - windowStart;
      visualEnd = Math.Clamp(visualEnd, windowStart, windowEnd) - windowStart;
      if (visualEnd <= visualStart)
      {
        continue;
      }

      var kind = span.SemanticKind;
      if (kind == "strong")
      {
        strongProps ??= new ProseTextRunProperties(boldTypeface, FontSize, baseForeground, null);
        runs.Add(new(visualStart, visualEnd - visualStart, strongProps));
      }
      else if (kind == "code")
      {
        codeProps ??= new ProseTextRunProperties(monospace, Math.Max(8, FontSize * 0.9), baseForeground, codeBackgroundBrush);
        runs.Add(new(visualStart, visualEnd - visualStart, codeProps));
      }
      else if (kind == "link")
      {
        linkProps ??= new ProseTextRunProperties(baseTypeface, FontSize, linkBrush ?? baseForeground, null);
        runs.Add(new(visualStart, visualEnd - visualStart, linkProps));
      }
      else if (kind == "heading" &&
        TryResolveHeadingLevel(spans, i, out var level))
      {
        // prose.scss ladder: h1 base+16, h2 base+8, h3 base+4, h4-h6 inherit;
        // all heading levels share weight 700 and line-height 1.2.
        var headingRun = level switch
        {
          1 => h1Props ??= new ProseTextRunProperties(boldTypeface, FontSize + 16, baseForeground, null),
          2 => h2Props ??= new ProseTextRunProperties(boldTypeface, FontSize + 8, baseForeground, null),
          3 => h3Props ??= new ProseTextRunProperties(boldTypeface, FontSize + 4, baseForeground, null),
          _ => h4Props ??= new ProseTextRunProperties(boldTypeface, FontSize, baseForeground, null),
        };
        runs.Add(new(visualStart, visualEnd - visualStart, headingRun));
      }
      else if (kind == "quote")
      {
        quoteProps ??= new ProseTextRunProperties(baseTypeface, FontSize, quietBrush ?? baseForeground, null);
        runs.Add(new(visualStart, visualEnd - visualStart, quoteProps));
        decorationsToDraw.Add(new QuoteBorderDecoration(visualStart, visualEnd, quietBrush));
      }
      else if (kind is "list" or "task")
      {
        decorationsToDraw.Add(new ListMarkerDecoration(visualStart, quietBrush));
      }
    }

    if (runs.Count > 0)
    {
      runs.Sort(static (left, right) => left.Start.CompareTo(right.Start));
      styleOverrides = runs;
    }
    if (decorationsToDraw.Count > 0)
    {
      decorations = decorationsToDraw;
    }
  }

  /// <summary>
  /// Derives heading levels (1-6) in O(1) by pairing a heading text span with the
  /// hidden marker span immediately before it (walking back across any contiguous
  /// spans belonging to the same heading NodeId).
  /// </summary>
  private static bool TryResolveHeadingLevel(
    IReadOnlyList<FsusMarkdownProjectionSpan> spans,
    int spanIndex,
    out int level)
  {
    var nodeId = spans[spanIndex].NodeId;
    for (var j = spanIndex; j > 0; j -= 1)
    {
      var current = spans[j];
      if (!string.Equals(current.NodeId, nodeId, StringComparison.Ordinal))
      {
        break;
      }
      var previous = spans[j - 1];
      if (previous.Kind == FsusMarkdownProjectionSpanKind.HiddenMarker &&
        previous.SourceRange.End == current.SourceRange.Start &&
        current.SemanticKind == "heading")
      {
        var candidate = previous.SourceRange.End - previous.SourceRange.Start;
        if (candidate >= 1 && candidate <= 6)
        {
          level = candidate;
          return true;
        }
      }
    }
    level = 0;
    return false;
  }

  private bool UpdateLineIndex(
    string previous,
    string current,
    int editFrom = -1,
    int editTo = -1,
    int editInsertLength = -1)
  {
    if (previous.Length == 0 || lineStarts.Count == 0)
    {
      RebuildLineIndex(current);
      return false;
    }
    if (string.Equals(previous, current, StringComparison.Ordinal))
    {
      return true;
    }

    int prefix;
    int previousSuffix;
    int currentSuffix;
    if (editFrom >= 0 &&
      editTo >= editFrom &&
      editTo <= previous.Length &&
      editInsertLength >= 0 &&
      editFrom + editInsertLength <= current.Length &&
      previous.Length - (editTo - editFrom) + editInsertLength == current.Length)
    {
      prefix = editFrom;
      previousSuffix = editTo;
      currentSuffix = editFrom + editInsertLength;
    }
    else
    {
      prefix = previous.AsSpan().CommonPrefixLength(current.AsSpan());
      previousSuffix = previous.Length;
      currentSuffix = current.Length;
      while (previousSuffix > prefix &&
        currentSuffix > prefix &&
        previous[previousSuffix - 1] == current[currentSuffix - 1])
      {
        previousSuffix -= 1;
        currentSuffix -= 1;
      }
    }

    var prefixLine = FindLineIndex(prefix);
    var rebuildStart = lineStarts[prefixLine];
    var suffixLine = LowerBound(lineStarts, previousSuffix);
    if (suffixLine < lineStarts.Count &&
      lineStarts[suffixLine] == previousSuffix &&
      previousSuffix > prefix)
    {
      // The newline immediately before lineStarts[suffixLine] was inside the replaced range.
      suffixLine += 1;
    }
    var previousAnchor = suffixLine < lineStarts.Count
      ? lineStarts[suffixLine]
      : previous.Length;
    var delta = current.Length - previous.Length;
    var currentAnchor = previousAnchor + delta;
    if (currentAnchor < rebuildStart ||
      currentAnchor < 0 ||
      currentAnchor > current.Length)
    {
      RebuildLineIndex(current);
      return false;
    }

    // Fast path: single-line edit with no newline added or removed — update lineStarts and lineTops in place!
    var expectedNextLine = prefixLine + 1;
    var isSingleLineRange = suffixLine == expectedNextLine ||
      (suffixLine == lineStarts.Count && prefixLine == lineStarts.Count - 1);
    if (isSingleLineRange)
    {
      var middleSpan = current.AsSpan(rebuildStart, currentAnchor - rebuildStart);
      var nlIdx = middleSpan.IndexOf('\n');
      var hasEmbeddedLineBreak = nlIdx >= 0 && rebuildStart + nlIdx + 1 < currentAnchor;
      if (!hasEmbeddedLineBreak)
      {
        if (delta != 0)
        {
          for (var i = suffixLine; i < lineStarts.Count; i += 1)
          {
            lineStarts[i] += delta;
          }
        }
        incrementalIndexUpdateCount += 1;
        if (!double.IsNaN(lineMetricsWidth) && lineTops.Count == lineStarts.Count + 1)
        {
          var newLineHeight = MeasureEstimatedLineHeight(current.AsSpan(), prefixLine, lineMetricsWidth);
          var oldLineHeight = lineTops[prefixLine + 1] - lineTops[prefixLine];
          var heightDelta = newLineHeight - oldLineHeight;
          if (Math.Abs(heightDelta) > 0.001)
          {
            for (var i = prefixLine + 1; i < lineTops.Count; i += 1)
            {
              lineTops[i] += heightDelta;
            }
          }
          return true;
        }
        lineMetricsWidth = double.NaN;
        return false;
      }
    }

    var middleStarts = new List<int>(4);
    var lastAdded = lineStarts[prefixLine];
    var scanPos = rebuildStart;
    var scanSpan = current.AsSpan();
    while (scanPos < currentAnchor)
    {
      var rel = scanSpan.Slice(scanPos, currentAnchor - scanPos).IndexOf('\n');
      if (rel < 0)
      {
        break;
      }
      var nextStart = scanPos + rel + 1;
      if (nextStart < currentAnchor && nextStart != lastAdded)
      {
        middleStarts.Add(nextStart);
        lastAdded = nextStart;
      }
      scanPos = nextStart;
    }

    // Deduplicate boundary if first shifted suffix equals lastAdded
    var effectiveSuffixLine = suffixLine;
    while (effectiveSuffixLine < lineStarts.Count &&
      lineStarts[effectiveSuffixLine] + delta == lastAdded)
    {
      effectiveSuffixLine += 1;
    }

    var canSpliceTops = !double.IsNaN(lineMetricsWidth) &&
      lineTops.Count == lineStarts.Count + 1 &&
      effectiveSuffixLine <= lineStarts.Count;
    var rangeStartTop = canSpliceTops ? lineTops[prefixLine] : 0d;
    var oldRangeEndTop = canSpliceTops ? lineTops[effectiveSuffixLine] : 0d;

    var removeStart = prefixLine + 1;
    var removeCount = Math.Max(0, effectiveSuffixLine - removeStart);
    if (delta != 0)
    {
      for (var i = effectiveSuffixLine; i < lineStarts.Count; i += 1)
      {
        lineStarts[i] += delta;
      }
    }
    if (removeCount == middleStarts.Count)
    {
      for (var i = 0; i < middleStarts.Count; i += 1)
      {
        lineStarts[removeStart + i] = middleStarts[i];
      }
    }
    else
    {
      if (removeCount > 0)
      {
        lineStarts.RemoveRange(removeStart, removeCount);
      }
      if (middleStarts.Count > 0)
      {
        lineStarts.InsertRange(removeStart, middleStarts);
      }
    }
    if (lineStarts.Count == 0 || lineStarts[0] != 0)
    {
      RebuildLineIndex(current);
      return false;
    }

    incrementalIndexUpdateCount += 1;
    if (canSpliceTops)
    {
      var oldTopCount = removeCount + 1;
      var newTopCount = middleStarts.Count + 1;
      Span<double> stackTops = stackalloc double[64];
      double[]? rentedTops = newTopCount > stackTops.Length ? new double[newTopCount] : null;
      var newEndTops = rentedTops is not null ? rentedTops.AsSpan() : stackTops[..newTopCount];

      var runningTop = rangeStartTop;
      for (var k = 0; k < newTopCount; k += 1)
      {
        runningTop += MeasureEstimatedLineHeight(scanSpan, prefixLine + k, lineMetricsWidth);
        newEndTops[k] = runningTop;
      }
      var heightDelta = runningTop - oldRangeEndTop;

      var topStart = prefixLine + 1;
      if (oldTopCount == newTopCount)
      {
        for (var k = 0; k < newTopCount; k += 1)
        {
          lineTops[topStart + k] = newEndTops[k];
        }
      }
      else if (newTopCount < oldTopCount)
      {
        for (var k = 0; k < newTopCount; k += 1)
        {
          lineTops[topStart + k] = newEndTops[k];
        }
        var dropCount = oldTopCount - newTopCount;
        if (dropCount == 1)
        {
          lineTops.RemoveAt(topStart + newTopCount);
        }
        else
        {
          lineTops.RemoveRange(topStart + newTopCount, dropCount);
        }
      }
      else
      {
        for (var k = 0; k < oldTopCount; k += 1)
        {
          lineTops[topStart + k] = newEndTops[k];
        }
        var extraCount = newTopCount - oldTopCount;
        if (extraCount == 1)
        {
          lineTops.Insert(topStart + oldTopCount, newEndTops[oldTopCount]);
        }
        else
        {
          var extra = new double[extraCount];
          newEndTops[oldTopCount..].CopyTo(extra);
          lineTops.InsertRange(topStart + oldTopCount, extra);
        }
      }

      if (Math.Abs(heightDelta) > 0.001)
      {
        for (var i = topStart + newTopCount; i < lineTops.Count; i += 1)
        {
          lineTops[i] += heightDelta;
        }
      }
      if (lineTops.Count == lineStarts.Count + 1)
      {
        return true;
      }
    }

    lineMetricsWidth = double.NaN;
    return false;
  }

  private double MeasureEstimatedLineHeight(ReadOnlySpan<char> textSpan, int line, double width)
  {
    var lineCount = lineStarts.Count;
    var start = lineStarts[line];
    var end = line + 1 < lineCount
      ? Math.Max(start, lineStarts[line + 1] - 1)
      : textSpan.Length;
    var length = Math.Max(0, end - start);
    var latinColumnWidth = Math.Max(1, FontSize * 0.56);
    var cjkColumnWidth = Math.Max(latinColumnWidth, FontSize);
    var invWidth = 1d / Math.Max(1, width);
    double columns;
    if (length == 0)
    {
      columns = 0d;
    }
    else
    {
      var lineSpan = textSpan.Slice(start, length);
      if (Ascii.IsValid(lineSpan))
      {
        columns = length * latinColumnWidth;
      }
      else
      {
        columns = 0d;
        foreach (var rune in lineSpan.EnumerateRunes())
        {
          columns += rune.Value >= 0x2E80 ? cjkColumnWidth : latinColumnWidth;
        }
      }
    }
    var wraps = Math.Max(1, (int)Math.Ceiling(columns * invWidth));
    return wraps * EstimatedLineHeight;
  }

  private void RebuildLineIndex(string source)
  {
    lineStarts.Clear();
    lineStarts.Add(0);
    var span = source.AsSpan();
    var pos = 0;
    while (pos < span.Length)
    {
      var rel = span[pos..].IndexOf('\n');
      if (rel < 0)
      {
        break;
      }
      var nextStart = pos + rel + 1;
      if (nextStart < span.Length)
      {
        lineStarts.Add(nextStart);
      }
      pos = nextStart;
    }
    lineMetricsWidth = double.NaN;
    fullIndexBuildCount += 1;
  }

  private void EnsureLineMetrics(double width)
  {
    if (!double.IsNaN(lineMetricsWidth) &&
      Math.Abs(lineMetricsWidth - width) < 0.5 &&
      lineTops.Count == lineStarts.Count + 1)
    {
      return;
    }
    lineMetricsWidth = width;
    lineTops.Clear();
    if (lineTops.Capacity < lineStarts.Count + 1)
    {
      lineTops.Capacity = lineStarts.Count + 1;
    }
    lineTops.Add(0);
    var latinColumnWidth = Math.Max(1, FontSize * 0.56);
    var cjkColumnWidth = Math.Max(latinColumnWidth, FontSize);
    var invWidth = 1d / Math.Max(1, width);
    var estimatedLineHeight = EstimatedLineHeight;
    var textSpan = text.AsSpan();
    var lineCount = lineStarts.Count;
    for (var line = 0; line < lineCount; line += 1)
    {
      var start = lineStarts[line];
      var end = line + 1 < lineCount
        ? Math.Max(start, lineStarts[line + 1] - 1)
        : textSpan.Length;
      var length = Math.Max(0, end - start);
      var lineSpan = textSpan.Slice(start, length);
      double columns;
      if (length == 0)
      {
        columns = 0d;
      }
      else if (Ascii.IsValid(lineSpan))
      {
        columns = length * latinColumnWidth;
      }
      else
      {
        columns = 0d;
        foreach (var rune in lineSpan.EnumerateRunes())
        {
          columns += rune.Value >= 0x2E80 ? cjkColumnWidth : latinColumnWidth;
        }
      }
      var wraps = Math.Max(1, (int)Math.Ceiling(columns * invWidth));
      lineTops.Add(lineTops[^1] + (wraps * estimatedLineHeight));
    }
  }

  private int FindLineForY(double visualY)
  {
    var target = Math.Max(0, visualY);
    var low = 0;
    var high = Math.Max(0, lineTops.Count - 1);
    while (low < high)
    {
      var middle = low + ((high - low) / 2);
      if (lineTops[middle + 1] <= target)
      {
        low = middle + 1;
      }
      else
      {
        high = middle;
      }
    }
    return Math.Clamp(low, 0, Math.Max(0, lineStarts.Count - 1));
  }

  private int FindLineIndex(int visualOffset)
  {
    var insertion = LowerBound(lineStarts, Math.Clamp(visualOffset, 0, text.Length));
    if (insertion < lineStarts.Count && lineStarts[insertion] == visualOffset)
    {
      return insertion;
    }
    return Math.Max(0, insertion - 1);
  }

  private static int LowerBound(IReadOnlyList<int> values, int target)
  {
    var low = 0;
    var high = values.Count;
    while (low < high)
    {
      var middle = low + ((high - low) / 2);
      if (values[middle] < target)
      {
        low = middle + 1;
      }
      else
      {
        high = middle;
      }
    }
    return low;
  }

  private IBrush? ResolveBrush(string key) =>
    this.TryFindResource(key, out var resource) && resource is IBrush brush ? brush : null;

  private sealed class ProseTextRunProperties(
    Typeface typeface,
    double fontRenderingEmSize,
    IBrush? foregroundBrush,
    IBrush? backgroundBrush) : TextRunProperties
  {
    public override Typeface Typeface { get; } = typeface;

    public override double FontRenderingEmSize { get; } = fontRenderingEmSize;

    public override TextDecorationCollection? TextDecorations => null;

    public override IBrush? ForegroundBrush { get; } = foregroundBrush;

    public override IBrush? BackgroundBrush { get; } = backgroundBrush;

    public override CultureInfo? CultureInfo => null;

    public override FontFeatureCollection? FontFeatures => null;

    public override BaselineAlignment BaselineAlignment => BaselineAlignment.Baseline;
  }

  private abstract class ProseDecoration(int visualStart, int visualEnd)
  {
    protected readonly int VisualStart = visualStart;
    protected readonly int VisualEnd = visualEnd;

    public abstract void Draw(DrawingContext context, TextLayout layout, double[] lineTops, int[] lineEnds);
  }

  private sealed class QuoteBorderDecoration(
    int visualStart,
    int visualEnd,
    IBrush? brush) : ProseDecoration(visualStart, visualEnd)
  {
    public override void Draw(DrawingContext context, TextLayout layout, double[] lineTops, int[] lineEnds)
    {
      if (brush is null || layout.TextLines.Count == 0)
      {
        return;
      }
      var first = LineBounds(layout, VisualStart, lineTops, lineEnds);
      var last = LineBounds(layout, Math.Max(VisualStart, VisualEnd - 1), lineTops, lineEnds);
      if (first is null)
      {
        return;
      }
      var top = first.Value.Top;
      var bottom = last?.Bottom ?? first.Value.Bottom;
      context.FillRectangle(
        brush,
        new Rect(Math.Max(0, first.Value.Left - 8), top, 2, Math.Max(2, bottom - top)));
    }
  }

  private sealed class ListMarkerDecoration(
    int visualStart,
    IBrush? brush) : ProseDecoration(visualStart, visualStart)
  {
    public override void Draw(DrawingContext context, TextLayout layout, double[] lineTops, int[] lineEnds)
    {
      if (brush is null)
      {
        return;
      }
      var line = LineBounds(layout, VisualStart, lineTops, lineEnds);
      if (line is null)
      {
        return;
      }
      var size = 4d;
      var top = line.Value.Top + (line.Value.Height * 0.6) - (size / 2);
      context.DrawRectangle(
        brush,
        null,
        new RoundedRect(
          new Rect(Math.Max(2, line.Value.Left - 14), top, size, size),
          size / 2));
    }
  }

  private static Rect? LineBounds(TextLayout layout, int visualOffset, double[] lineTops, int[] lineEnds)
  {
    var count = layout.TextLines.Count;
    if (count == 0)
    {
      return null;
    }
    var clamped = Math.Max(0, visualOffset);
    if (lineTops.Length == count && lineEnds.Length == count)
    {
      // O(log L) binary search for first line where lineEnds[i] > clamped.
      var lo = 0;
      var hi = count - 1;
      while (lo < hi)
      {
        var mid = lo + ((hi - lo) >> 1);
        if (lineEnds[mid] <= clamped)
        {
          lo = mid + 1;
        }
        else
        {
          hi = mid;
        }
      }
      var position = layout.HitTestTextPosition(clamped);
      return new Rect(position.Left, lineTops[lo], Math.Max(position.Width, 1), layout.TextLines[lo].Height);
    }
    var lineTop = 0d;
    foreach (var line in layout.TextLines)
    {
      var lineEnd = line.FirstTextSourceIndex + line.Length;
      if (clamped < lineEnd || ReferenceEquals(line, layout.TextLines[^1]))
      {
        var position = layout.HitTestTextPosition(clamped);
        return new Rect(position.Left, lineTop, Math.Max(position.Width, 1), line.Height);
      }
      lineTop += line.Height;
    }
    return null;
  }
}

internal static class FsusMarkdownProjectionArchitecture
{
  public static void EnsureSupported(
    IEnumerable<Control> nativeControls,
    FsusMarkdownEditorProjectionState projectionState)
  {
    ArgumentNullException.ThrowIfNull(nativeControls);
    ArgumentNullException.ThrowIfNull(projectionState);
    var actual = Capture(nativeControls, projectionState);
    if (!IsSupported(actual))
    {
      throw new InvalidOperationException(
        "The native Markdown projection surface violated its single-owner architecture.");
    }
  }

  public static IReadOnlyList<FsusMarkdownEditorShellMutation> EvaluateMutations()
  {
    var baseline = Capture(
      [new TextBox(), new FsusMarkdownEditorProjectionView()],
      new FsusMarkdownEditorProjectionState());
    var secondParser = baseline with
    {
      NativeControlTypes =
      [
        .. baseline.NativeControlTypes,
        "FsusUI.Avalonia.Controls.MutatedMarkdownParserControl",
      ],
    };
    var webView = baseline with
    {
      NativeControlTypes =
      [
        .. baseline.NativeControlTypes,
        "Avalonia.Controls.MutatedWebView",
      ],
    };
    var perBlockTextBox = baseline with
    {
      NativeControlTypes =
      [
        .. baseline.NativeControlTypes,
        typeof(TextBox).FullName!,
      ],
    };
    var fullRebuild = baseline with { HasIncrementalAdvance = false };

    return
    [
      Evaluate("second-parser", baseline, secondParser),
      Evaluate("webview", baseline, webView),
      Evaluate("per-block-textbox", baseline, perBlockTextBox),
      Evaluate("full-rebuild", baseline, fullRebuild),
    ];
  }

  private static ArchitectureShape Capture(
    IEnumerable<Control> nativeControls,
    FsusMarkdownEditorProjectionState projectionState)
  {
    var controlTypes = nativeControls
      .Select(control => control.GetType().FullName ?? control.GetType().Name)
      .Order(StringComparer.Ordinal)
      .ToArray();
    var hasIncrementalAdvance = projectionState is not null;
    return new(controlTypes, hasIncrementalAdvance);
  }

  private static bool IsSupported(ArchitectureShape shape)
  {
    if (!shape.HasIncrementalAdvance) return false;
    var textBoxCount = 0;
    var types = shape.NativeControlTypes;
    for (var i = 0; i < types.Count; i++)
    {
      var type = types[i];
      if ((type.Contains("Markdown", StringComparison.Ordinal) && type.Contains("Parser", StringComparison.Ordinal)) ||
          type.Contains("WebView", StringComparison.OrdinalIgnoreCase))
      {
        return false;
      }
      if (string.Equals(type, typeof(TextBox).FullName, StringComparison.Ordinal)) textBoxCount++;
    }
    return textBoxCount == 1;
  }

  private static FsusMarkdownEditorShellMutation Evaluate(
    string kind,
    ArchitectureShape baseline,
    ArchitectureShape mutated) =>
    new(
      kind,
      string.Equals(
        baseline.Signature,
        mutated.Signature,
        StringComparison.Ordinal),
      IsSupported(mutated));

  private readonly struct ArchitectureShape(
    IReadOnlyList<string> nativeControlTypes,
    bool hasIncrementalAdvance)
  {
    public IReadOnlyList<string> NativeControlTypes { get; init; } = nativeControlTypes;
    public bool HasIncrementalAdvance { get; init; } = hasIncrementalAdvance;

    public string Signature =>
      $"{string.Join('\u001F', NativeControlTypes)}\u001E" +
      HasIncrementalAdvance;
  }
}
