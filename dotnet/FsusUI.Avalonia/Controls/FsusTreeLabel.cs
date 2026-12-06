using Avalonia;
using Avalonia.Controls;
using Avalonia.Media;
using Avalonia.Media.TextFormatting;
using Avalonia.Threading;
using Avalonia.VisualTree;
using System.Globalization;

namespace FsusUI.Avalonia.Controls;

// Only the tree's plain default labels use these caches. TextBlock retains ownership
// of each layout, rendering, inherited styling, clipping and automation.
internal sealed class FsusTreeLabel : TextBlock
{
  private static readonly Queue<FsusTreeLabel> PendingCleanup = new();
  // TextRunCache is an Unstable Avalonia 12.0.4 API: reverify ownership and
  // stock paragraph parity before upgrading the pinned Avalonia dependency.
  private TextRunCache? shapingCache;
  private LayoutCache? cache;
  private TopLevel? cachedTopLevel;

  private sealed class LayoutCache
  {
    public LayoutKey? MeasuredKey;
    public LayoutKey? ArrangedKey;
    public Size MeasuredSize;
    public Size ArrangedSize;
    public LayoutKey? ShapingKey;
    public bool CleanupPosted;
  }

  protected override Type StyleKeyOverride => typeof(TextBlock);

  protected override Size MeasureOverride(Size availableSize)
  {
    var key = Capture(availableSize);
    var state = cache;
    if (key is not null && state is not null && key == state.MeasuredKey) return state.MeasuredSize;
    if (state is not null)
    {
      state.MeasuredKey = null;
      state.ArrangedKey = null;
    }
    var size = base.MeasureOverride(availableSize);
    if (key is not null)
    {
      state ??= (cache = new LayoutCache());
      state.MeasuredKey = key;
      state.MeasuredSize = size;
    }
    return size;
  }

  protected override Size ArrangeOverride(Size finalSize)
  {
    var key = Capture(finalSize);
    var state = cache;
    if (key is not null && state is not null && key == state.ArrangedKey) return state.ArrangedSize;
    if (state is not null)
    {
      state.ArrangedKey = null;
    }
    var size = base.ArrangeOverride(finalSize);
    if (key is not null)
    {
      state ??= (cache = new LayoutCache());
      state.ArrangedKey = key;
      state.ArrangedSize = size;
    }
    return size;
  }

  protected override TextLayout CreateTextLayout(string? text)
  {
    // Paragraph line spacing is internal to Avalonia; nonzero spacing stays stock.
    var key = this.IsAttachedToVisualTree() && LineSpacing == 0 ? Capture(default) : null;
    if (key is null)
    {
      ReleaseShapingCache();
      return base.CreateTextLayout(text);
    }
    var state = cache ??= new LayoutCache();
    if (key != state.ShapingKey)
    {
      shapingCache?.Invalidate();
      state.ShapingKey = key;
    }
    shapingCache ??= new TextRunCache();

    // Match TextBlock's plain-string paragraph construction. Only shaped runs
    // survive a same-context remount; every TextLayout remains owned by TextBlock.
    var properties = new GenericTextRunProperties(
      new Typeface(FontFamily, FontStyle, FontWeight, FontStretch), FontSize,
      TextDecorations, Foreground, fontFeatures: FontFeatures);
    var paragraph = new GenericTextParagraphProperties(
      FlowDirection, IsMeasureValid ? TextAlignment : TextAlignment.Left, true, false,
      properties, TextWrapping, LineHeight, 0, LetterSpacing);
    var maximum = GetMaxSizeFromConstraint();
    return new TextLayout(
      new SimpleTextSource(text ?? string.Empty, properties), paragraph, TextTrimming,
      maximum.Width, maximum.Height, MaxLines, shapingCache);
  }

  protected override void OnAttachedToVisualTree(VisualTreeAttachmentEventArgs e)
  {
    base.OnAttachedToVisualTree(e);
    cachedTopLevel = TopLevel.GetTopLevel(this);
  }

  protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
  {
    cachedTopLevel = null;
    base.OnDetachedFromVisualTree(e);
    if (shapingCache is null) return;
    var state = cache ??= new LayoutCache();
    if (state.CleanupPosted) return;
    state.CleanupPosted = true;
    // Whole-tree moves can detach thousands of labels in one dispatcher turn.
    PendingCleanup.Enqueue(this);
    if (PendingCleanup.Count == 1)
      Dispatcher.UIThread.Post(ReleaseDetachedCaches, DispatcherPriority.Background);
  }

  private static void ReleaseDetachedCaches()
  {
    while (PendingCleanup.TryDequeue(out var label))
    {
      if (label.cache is not null) label.cache.CleanupPosted = false;
      if (!label.IsAttachedToVisualTree()) label.ReleaseShapingCache();
    }
  }

  private void ReleaseShapingCache()
  {
    shapingCache?.Dispose();
    shapingCache = null;
    if (cache is not null)
    {
      cache.ShapingKey = null;
    }
  }

  private LayoutKey? Capture(Size constraint) =>
    Inlines is { Count: > 0 } || FontFeatures is { Count: > 0 } || TextDecorations is { Count: > 0 }
      ? null
      : new LayoutKey(
        constraint, Text, FontFamily, FontSize, FontStyle, FontWeight, FontStretch,
        FlowDirection, LineHeight, LineSpacing, LetterSpacing, MaxLines,
        TextWrapping, TextTrimming, TextAlignment, Padding, UseLayoutRounding,
        (cachedTopLevel ?? TopLevel.GetTopLevel(this))?.RenderScaling ?? 1,
        ActualThemeVariant, CultureInfo.CurrentCulture.Name, CultureInfo.CurrentUICulture.Name, Foreground);

  private readonly record struct LayoutKey(
    Size Constraint, string? Text, FontFamily FontFamily, double FontSize,
    FontStyle FontStyle, FontWeight FontWeight, FontStretch FontStretch,
    FlowDirection FlowDirection, double LineHeight, double LineSpacing,
    double LetterSpacing, int MaxLines, TextWrapping TextWrapping,
    TextTrimming TextTrimming, TextAlignment TextAlignment, Thickness Padding,
    bool UseLayoutRounding, double Scale, object Theme, string Culture, string UICulture,
    IBrush? Foreground);
}
