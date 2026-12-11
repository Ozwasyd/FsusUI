using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Collections;
using Avalonia.Controls;
using Avalonia.Controls.Templates;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.Threading;
using Avalonia.VisualTree;
using FsusUI.Avalonia.Overlay;
using System.Collections.ObjectModel;
using System.Globalization;

namespace FsusUI.Avalonia.Controls;

public partial class FsusTree : ContentControl
{
  private readonly List<FsusTreeNodeView> flattenedNodes = [];
  private readonly ReadOnlyCollection<FsusTreeNodeView> flattenedNodesReadOnly;
  private readonly Dictionary<string, int> flattenedIndexByKey = new(StringComparer.Ordinal);
  private int flattenedIndexDirtyFrom = int.MaxValue;
  private bool hasDuplicateNodeKeys;
  private readonly Dictionary<string, FsusTreeNode> nodesByKey = new(StringComparer.Ordinal);
  private readonly HashSet<string> expandedKeys = new(StringComparer.Ordinal);
  private readonly HashSet<string> selectedKeys = new(StringComparer.Ordinal);
  private readonly HashSet<string> checkedKeys = new(StringComparer.Ordinal);
  private readonly EventHandler nodePresentationHandler;
  private readonly HashSet<FsusTreeNode> presentationSubscriptions = [];
  private readonly HashSet<FsusTreeNode> currentPresentationNodes = [];
  private readonly List<FsusTreeNode> removedPresentationNodes = [];
  private readonly Dictionary<string, Border> renderedRows = new(StringComparer.Ordinal);
  private readonly Dictionary<Border, FsusTreeNodeView> rowNodeViews = [];
  private readonly Dictionary<string, FsusTreeLazyLoadState> lazyLoadStates = new(StringComparer.Ordinal);
  private readonly StackPanel rowsPanel = new();
  private readonly AvaloniaList<Control> virtualRows = [];
  private FsusTreeViewportItems? viewportItems;
  private bool usingViewport;
  private bool boundedViewport;
  private bool requireLegacyRowGeometry;
  private bool fullEffectiveViewport;
  private bool viewportDetached;
  private int detachVersion;
  private Size? lastAvailableSize;
  private ViewportAncestorStamp[] verifiedAncestors = [];
  private readonly struct ViewportAncestorStamp(Visual visual, Rect bounds, object? clip,
    bool clipToBounds, Matrix transform, RelativePoint origin, double width, double height,
    double minWidth, double minHeight, double maxWidth, double maxHeight, Thickness margin)
  {
    public readonly Visual Visual = visual;
    public readonly Rect Bounds = bounds;
    public readonly object? Clip = clip;
    public readonly bool ClipToBounds = clipToBounds;
    public readonly Matrix Transform = transform;
    public readonly RelativePoint Origin = origin;
    public readonly double Width = width;
    public readonly double Height = height;
    public readonly double MinWidth = minWidth;
    public readonly double MinHeight = minHeight;
    public readonly double MaxWidth = maxWidth;
    public readonly double MaxHeight = maxHeight;
    public readonly Thickness Margin = margin;

    public bool MatchesExceptBounds(in ViewportAncestorStamp other) =>
      ReferenceEquals(Visual, other.Visual) &&
      Equals(Clip, other.Clip) &&
      ClipToBounds == other.ClipToBounds &&
      Transform == other.Transform &&
      Origin == other.Origin &&
      Width.Equals(other.Width) && Height.Equals(other.Height) &&
      MinWidth.Equals(other.MinWidth) && MinHeight.Equals(other.MinHeight) &&
      MaxWidth.Equals(other.MaxWidth) && MaxHeight.Equals(other.MaxHeight) &&
      Margin == other.Margin;

    public bool Matches(in ViewportAncestorStamp other) =>
      Bounds == other.Bounds && MatchesExceptBounds(in other);
  }
  // Read geometry without creating or applying a transform.
  private static Matrix ReadVisualTransform(Visual visual) =>
    visual.GetValue(Visual.RenderTransformProperty)?.Value ?? Matrix.Identity;
  private ViewportAncestorStamp[] CaptureAncestorStamp()
  {
    var count = 0;
    for (var v = this.GetVisualParent(); v is not null; v = v.GetVisualParent()) count++;
    if (count == 0) return [];
    var result = new ViewportAncestorStamp[count];
    var i = 0;
    for (var v = this.GetVisualParent(); v is not null; v = v.GetVisualParent())
    {
      var l = v as global::Avalonia.Layout.Layoutable;
      result[i++] = new ViewportAncestorStamp(v, v.Bounds, v.Clip, v.ClipToBounds,
        ReadVisualTransform(v), v.RenderTransformOrigin,
        l?.Width ?? double.NaN, l?.Height ?? double.NaN,
        l?.MinWidth ?? 0, l?.MinHeight ?? 0, l?.MaxWidth ?? double.PositiveInfinity,
        l?.MaxHeight ?? double.PositiveInfinity, l?.Margin ?? default);
    }
    return result;
  }
  private static bool AncestorStampsEqual(ViewportAncestorStamp[] a, ViewportAncestorStamp[] b)
  {
    if (a.Length != b.Length) return false;
    for (var i = 0; i < a.Length; i++) if (!a[i].Matches(in b[i])) return false;
    return true;
  }
  private bool HasSimpleViewportGeometry()
  {
    for (Visual? v = this; v is not null; v = v.GetVisualParent())
    {
      if (v.Clip is not null || ReadVisualTransform(v) != Matrix.Identity)
      {
        return false;
      }
    }
    return true;
  }

  private bool HasScrollViewerAncestor()
  {
    for (Visual? v = this.GetVisualParent(); v is not null; v = v.GetVisualParent())
    {
      if (v is ScrollViewer)
      {
        return true;
      }
    }
    return false;
  }
  // A same-turn remount can retain the viewport proof only when the current
  // ancestry and clipping still contain the full control.
  private bool RevalidateTranslatedAncestorStamp()
  {
    var current = CaptureAncestorStamp();
    if (!fullEffectiveViewport || !boundedViewport || current.Length == 0 || current.Length != verifiedAncestors.Length ||
        Clip is not null || ReadVisualTransform(this) != Matrix.Identity) return false;
    for (var i = 0; i < current.Length; i++)
    {
      ref readonly var old = ref verifiedAncestors[i]; ref readonly var next = ref current[i];
      if (old.Bounds.Size != next.Bounds.Size || !old.MatchesExceptBounds(in next) ||
          next.Clip is not null || next.Transform != Matrix.Identity || next.Visual is ScrollViewer) return false;
    }
    var transformed = this.GetTransformedBounds();
    if (transformed is not { } actual || Bounds.Width <= 0 || Bounds.Height <= 0 ||
        !actual.Clip.Inflate(0.001).Contains(actual.Bounds.TransformToAABB(actual.Transform))) return false;
    verifiedAncestors = current;
    return true;
  }
  private Rect lastEffectiveViewport;
  private bool viewportCheckQueued;
  private void QueueViewportCheck()
  {
    if (viewportCheckQueued) return;
    viewportCheckQueued = true;
    Dispatcher.UIThread.Post(() =>
    {
      viewportCheckQueued = false;
      if (TopLevel.GetTopLevel(this) is null) return;
      var own = new Rect(Bounds.Size);
      var contains = ClipToBounds && HasSimpleViewportGeometry() && own.Width > 0 && own.Height > 0 &&
        lastEffectiveViewport.Inflate(0.001).Contains(own);
      if (contains) verifiedAncestors = CaptureAncestorStamp();
      if (contains == fullEffectiveViewport) return;
      fullEffectiveViewport = contains;
      RefreshRows(); InvalidateMeasure();
    }, DispatcherPriority.Render);
  }
  protected override Size MeasureOverride(Size availableSize)
  {
    if (lastAvailableSize is { } previousSize && previousSize != availableSize)
    {
      fullEffectiveViewport = false;
      RefreshRows();
      QueueViewportCheck();
    }
    lastAvailableSize = availableSize;
    var bounded = double.IsFinite(availableSize.Width) && availableSize.Width > 0 &&
      HorizontalAlignment == global::Avalonia.Layout.HorizontalAlignment.Stretch &&
      double.IsFinite(availableSize.Height) && availableSize.Height > 0 &&
      !HasScrollViewerAncestor();
    if (bounded != boundedViewport) { boundedViewport = bounded; RefreshRows(); }
    return base.MeasureOverride(availableSize);
  }
  private IList<Control> RowChildren => usingViewport ? virtualRows : rowsPanel.Children;

  private void SelectRowHost()
  {
    if (!ReferenceEquals(Content, rowsPanel) &&
        (viewportItems is null || !ReferenceEquals(Content, viewportItems))) return;
    var eligible = HorizontalAlignment == global::Avalonia.Layout.HorizontalAlignment.Stretch && ClipToBounds && HasSimpleViewportGeometry() && !viewportDetached && !requireLegacyRowGeometry && boundedViewport && fullEffectiveViewport && GetType() == typeof(FsusTree) && flattenedNodes.Count >= 250 &&
      RowPresenter is null && ActiveInlineEdit is null && Filter is null && ChildrenLoader is null;
    if (eligible == usingViewport) return;
    RowChildren.Clear();
    renderedRows.Clear();
    rowNodeViews.Clear();
    rowBoundStates.Clear();
    expansionRowContexts = null;
    usingViewport = eligible;
    if (eligible)
    {
      if (viewportItems is null)
      {
        viewportItems = new FsusTreeViewportItems(virtualRows, this);
        viewportItems.AddHandler(
          InputElement.PointerPressedEvent,
          OnRowsHostPointerPressed,
          RoutingStrategies.Bubble);
      }
      Content = viewportItems;
    }
    else Content = rowsPanel;
  }
  private Dictionary<string, FsusTreeRowContext>? expansionRowContexts;
  private CancellationTokenSource? loadCancellation;
  private TextBox? inlineEditor;
  private TopLevel? inlineEditTopLevel;
  private FsusTreeRowPresenter? rowPresenter;
  private double? rowMinHeight;
  private Thickness? rowPadding;
  private int loadVersion;

  public FsusTree()
  {
    flattenedNodesReadOnly = flattenedNodes.AsReadOnly();
    nodePresentationHandler = new NodePresentationSubscription(this).OnInvalidated;
    FsusComponentClasses.SetBaseClasses(this, "fsus-tree");
    Focusable = true;
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Tree);
    rowsPanel.AddHandler(
      InputElement.PointerPressedEvent,
      OnRowsHostPointerPressed,
      RoutingStrategies.Bubble);
    Content = rowsPanel;
    PropertyChanged += (_, e) => { if (e.Property == BoundsProperty || e.Property == ClipToBoundsProperty) QueueViewportCheck(); };
    EffectiveViewportChanged += (_, e) => { lastEffectiveViewport = e.EffectiveViewport; QueueViewportCheck(); };
    SyncState();
  }

  public string? AccessibleName { get; set; }
  public Collection<FsusTreeNode> Nodes { get; } = [];
  public FsusTreeSelectionMode SelectionMode { get; set; } = FsusTreeSelectionMode.Single;
  public bool Checkable { get; set; }
  public Func<FsusTreeNode, bool>? Filter { get; set; }
  public FsusTreeChildrenLoader? ChildrenLoader { get; set; }
  public Func<string, Rect>? NodeAnchorBoundsResolver { get; set; }
  public FsusTreeRowPresenter? RowPresenter
  {
    get => rowPresenter;
    set
    {
      if (ReferenceEquals(rowPresenter, value))
      {
        return;
      }

      rowPresenter = value;
      RefreshRows();
      SyncState();
    }
  }
  public double? RowMinHeight
  {
    get => rowMinHeight;
    set
    {
      if (rowMinHeight == value)
      {
        return;
      }

      if (value is < 0)
      {
        throw new ArgumentOutOfRangeException(nameof(value), "RowMinHeight cannot be negative.");
      }

      rowMinHeight = value;
      RefreshRows();
      SyncState();
    }
  }
  public Thickness? RowPadding
  {
    get => rowPadding;
    set
    {
      if (rowPadding == value)
      {
        return;
      }

      rowPadding = value;
      RefreshRows();
      SyncState();
    }
  }
  public string FocusedKey { get; private set; } = string.Empty;
  public bool LastLoadCanceled { get; private set; }
  public IReadOnlyList<FsusTreeNodeView> FlattenedNodes => flattenedNodesReadOnly;
  public IReadOnlySet<string> ExpandedKeys => expandedKeys;
  public IReadOnlySet<string> SelectedKeys => selectedKeys;
  public IReadOnlySet<string> CheckedKeys => checkedKeys;
  public FsusTreeInlineEditState? ActiveInlineEdit { get; private set; }

  public event EventHandler<FsusTreeNodeActivatedEventArgs>? NodeActivated;
  public event EventHandler<FsusTreeSelectionChangedEventArgs>? SelectionChanged;
  public event EventHandler<FsusTreeExpansionChangedEventArgs>? ExpansionChanged;
  public event EventHandler<FsusTreeLazyLoadEventArgs>? LazyLoadStateChanged;
  public event EventHandler<FsusTreeInlineEditCommitEventArgs>? InlineEditCommitRequested;
  public event EventHandler<FsusTreeInlineEditCanceledEventArgs>? InlineEditCanceled;

  public static readonly RoutedEvent<FsusTreeNodeContextEventArgs> NodeContextRequestedEvent =
    RoutedEvent.Register<FsusTree, FsusTreeNodeContextEventArgs>(
      nameof(NodeContextRequested),
      RoutingStrategies.Bubble);

  public event EventHandler<FsusTreeNodeContextEventArgs>? NodeContextRequested
  {
    add => AddHandler(NodeContextRequestedEvent, value);
    remove => RemoveHandler(NodeContextRequestedEvent, value);
  }

  public virtual void RefreshView()
  {
    SyncPresentationSubscriptions();
    flattenedNodes.Clear();
    if (Filter is null)
    {
      AddVisibleNodes(Nodes, 1);
    }
    else
    {
      AddFilteredNodes(Nodes, 1);
    }

    RebuildFlattenedIndex();

    if (
      flattenedNodes.Count > 0 &&
      !flattenedIndexByKey.ContainsKey(FocusedKey) &&
      ActiveInlineEdit?.Key != FocusedKey)
    {
      FocusedKey = flattenedNodes[0].Node.Key;
    }

    PrepareRowNodes();
    RefreshRows();
    SyncState();
  }

  private void RebuildFlattenedIndex()
  {
    flattenedIndexByKey.Clear();
    flattenedIndexByKey.EnsureCapacity(flattenedNodes.Count);
    for (var i = 0; i < flattenedNodes.Count; i += 1)
    {
      flattenedIndexByKey.TryAdd(flattenedNodes[i].Node.Key, i);
    }
    flattenedIndexDirtyFrom = int.MaxValue;
  }

  private void MarkFlattenedIndexDirtyFrom(int startIndex)
  {
    if (startIndex < flattenedIndexDirtyFrom)
    {
      flattenedIndexDirtyFrom = startIndex;
    }
  }

  private bool TryGetFlattenedIndex(string key, out int index)
  {
    if (string.IsNullOrEmpty(key))
    {
      index = -1;
      return false;
    }
    if (flattenedIndexDirtyFrom == int.MaxValue)
    {
      return flattenedIndexByKey.TryGetValue(key, out index);
    }
    if (flattenedIndexByKey.TryGetValue(key, out index) &&
      index >= 0 &&
      index < flattenedIndexDirtyFrom &&
      index < flattenedNodes.Count &&
      flattenedNodes[index].Node.Key == key)
    {
      return true;
    }
    RebuildFlattenedIndex();
    return flattenedIndexByKey.TryGetValue(key, out index);
  }

  public bool RefreshNodePresentation(string key)
  {
    if (string.IsNullOrEmpty(key) || !renderedRows.TryGetValue(key, out var row))
    {
      return false;
    }

    FsusTreeNodeView view;
    if (rowNodeViews.TryGetValue(row, out var cachedView) && cachedView.Node.Key == key)
    {
      view = cachedView;
    }
    else if (TryGetFlattenedIndex(key, out var idx) && idx >= 0 && idx < flattenedNodes.Count)
    {
      view = flattenedNodes[idx];
    }
    else
    {
      return false;
    }

    var context = CreateRowContext(view);
    var resolvedMinHeight = ResolveRowMinHeight();
    var resolvedPadding = ResolveRowPadding();
    ApplyRowState(row, context, resolvedMinHeight, resolvedPadding);
    if (
      ActiveInlineEdit is
      {
        Kind: FsusTreeInlineEditKind.Rename,
        Key: var editKey,
      } && editKey == key)
    {
      rowBoundStates.Remove(row);
      return true;
    }

    UpdateNodeContentInPlace(row, view, context);
    rowBoundStates[row] = new RowBoundState(context, view.Node.Label, resolvedMinHeight, resolvedPadding);
    return true;
  }

  public bool Expand(string key)
  {
    var node = FindNode(key);
    if (node is null || (node.Children.Count == 0 && !node.HasLazyChildren))
    {
      return false;
    }

    RefreshExpansion(key, expanded: true);
    return true;
  }

  public bool Collapse(string key)
  {
    if (!expandedKeys.Contains(key))
    {
      return false;
    }

    RefreshExpansion(key, expanded: false);
    return true;
  }

  internal virtual bool SupportsIncrementalExpansion => GetType() == typeof(FsusTree);

  internal virtual bool UsesRowWindow => false;

  internal virtual IReadOnlyList<FsusTreeNodeView> RowNodes => flattenedNodes;

  internal virtual void PrepareRowNodes()
  {
  }

  internal virtual void OnIncrementalExpansionApplied(
    int spliceIndex,
    bool wasWindowed,
    string previousFocusedKey,
    string toggledKey)
  {
  }

  private void RefreshExpansion(string key, bool expanded)
  {
    if (ActiveInlineEdit is null &&
      Filter is null &&
      SupportsIncrementalExpansion &&
      TryIncrementalExpansion(key, expanded))
    {
      return;
    }

    var previousContexts = expansionRowContexts;
    expansionRowContexts = null;
    if (ActiveInlineEdit is null && Filter is null)
    {
      var rowNodes = RowNodes;
      var contexts = new Dictionary<string, FsusTreeRowContext>(rowNodes.Count, StringComparer.Ordinal);
      for (var i = 0; i < rowNodes.Count; i += 1)
      {
        var view = rowNodes[i];
        if (!contexts.TryAdd(view.Node.Key, CreateRowContext(view)))
        {
          contexts = null;
          break;
        }
      }
      expansionRowContexts = contexts;
    }
    try
    {
      if (expanded) expandedKeys.Add(key);
      else expandedKeys.Remove(key);
      FocusedKey = key;
      RefreshView();
    }
    finally
    {
      expansionRowContexts = previousContexts;
    }
  }

  private bool TryIncrementalExpansion(string key, bool expanded)
  {
    var wasWindowed = UsesRowWindow;
    if (hasDuplicateNodeKeys)
    {
      return false;
    }
    if (!wasWindowed &&
      (renderedRows.Count != flattenedNodes.Count || RowChildren.Count != flattenedNodes.Count))
    {
      return false;
    }
    if (!TryGetFlattenedIndex(key, out var parentIdx) ||
      parentIdx < 0 ||
      parentIdx >= flattenedNodes.Count)
    {
      return false;
    }

    var parentView = flattenedNodes[parentIdx];
    var parentNode = parentView.Node;
    var wasExpanded = expandedKeys.Contains(key);
    var previousFocusedKey = FocusedKey;

    if (expanded == wasExpanded)
    {
      FocusedKey = key;
      if (previousFocusedKey != key)
      {
        RefreshNodePresentation(previousFocusedKey);
        RefreshNodePresentation(key);
      }
      SyncState();
      return true;
    }

    if (expanded)
    {
      expandedKeys.Add(key);
      FocusedKey = key;
      var newViews = new List<FsusTreeNodeView>(parentNode.Children.Count);
      var duplicateDetected = CollectExpandedSubtreeViews(parentNode.Children, parentView.Level + 1, newViews);
      if (!duplicateDetected)
      {
        for (var i = 0; i < newViews.Count; i += 1)
        {
          if (renderedRows.ContainsKey(newViews[i].Node.Key))
          {
            duplicateDetected = true;
            break;
          }
        }
      }
      if (duplicateDetected)
      {
        // Duplicate key: fall back to full RefreshView reconciliation.
        hasDuplicateNodeKeys = true;
        expandedKeys.Remove(key);
        FocusedKey = previousFocusedKey;
        return false;
      }

      if (wasWindowed)
      {
        if (newViews.Count > 0)
        {
          flattenedNodes.InsertRange(parentIdx + 1, newViews);
          MarkFlattenedIndexDirtyFrom(parentIdx + 1);
        }
        OnIncrementalExpansionApplied(parentIdx + 1, wasWindowed: true, previousFocusedKey, key);
        SyncState();
        return true;
      }

      var prevFocusIdx = previousFocusedKey != key &&
        TryGetFlattenedIndex(previousFocusedKey, out var pfi)
        ? pfi
        : -1;
      if (prevFocusIdx >= 0 && prevFocusIdx < parentIdx)
      {
        RefreshNodePresentation(previousFocusedKey);
      }

      if (newViews.Count > 0)
      {
        flattenedNodes.InsertRange(parentIdx + 1, newViews);
        MarkFlattenedIndexDirtyFrom(parentIdx + 1);
        if (UsesRowWindow)
        {
          OnIncrementalExpansionApplied(parentIdx + 1, wasWindowed: false, previousFocusedKey, key);
          SyncState();
          return true;
        }
        var wasViewport = usingViewport;
        SelectRowHost();
        if (usingViewport != wasViewport)
        {
          RefreshRows();
          OnIncrementalExpansionApplied(parentIdx + 1, wasWindowed: false, previousFocusedKey, key);
          SyncState();
          return true;
        }

        // Refresh parent before building children so RowPresenter receives contexts in visual order.
        RefreshNodePresentation(key);

        var resolvedMinHeight = ResolveRowMinHeight();
        var resolvedPadding = ResolveRowPadding();
        var newRows = new Control[newViews.Count];
        for (var i = 0; i < newViews.Count; i += 1)
        {
          var view = newViews[i];
          var context = CreateRowContext(view);
          var row = BuildRow(view, context, resolvedMinHeight, resolvedPadding);
          renderedRows[view.Node.Key] = row;
          rowNodeViews[row] = view;
          rowBoundStates[row] = new RowBoundState(context, view.Node.Label, resolvedMinHeight, resolvedPadding);
          newRows[i] = row;
        }

        if (!usingViewport)
        {
          rowsPanel.Children.InsertRange(parentIdx + 1, newRows);
        }
        else
        {
          virtualRows.InsertRange(parentIdx + 1, newRows);
        }
      }
      else
      {
        RefreshNodePresentation(key);
      }

      if (prevFocusIdx > parentIdx)
      {
        RefreshNodePresentation(previousFocusedKey);
      }
      OnIncrementalExpansionApplied(parentIdx + 1, wasWindowed: false, previousFocusedKey, key);
      SyncState();
      return true;
    }
    else
    {
      expandedKeys.Remove(key);
      FocusedKey = key;
      var parentLevel = parentView.Level;
      var removeEnd = parentIdx + 1;
      while (removeEnd < flattenedNodes.Count && flattenedNodes[removeEnd].Level > parentLevel)
      {
        removeEnd += 1;
      }
      var removeCount = removeEnd - (parentIdx + 1);
      if (wasWindowed)
      {
        if (removeCount > 0)
        {
          flattenedNodes.RemoveRange(parentIdx + 1, removeCount);
          MarkFlattenedIndexDirtyFrom(parentIdx + 1);
        }
        OnIncrementalExpansionApplied(parentIdx + 1, wasWindowed: true, previousFocusedKey, key);
        SyncState();
        return true;
      }

      if (removeCount > 0)
      {
        for (var i = parentIdx + 1; i < removeEnd; i += 1)
        {
          var childKey = flattenedNodes[i].Node.Key;
          if (renderedRows.Remove(childKey, out var removedRow))
          {
            rowNodeViews.Remove(removedRow);
            rowBoundStates.Remove(removedRow);
          }
        }
        flattenedNodes.RemoveRange(parentIdx + 1, removeCount);
        MarkFlattenedIndexDirtyFrom(parentIdx + 1);
        var wasViewport = usingViewport;
        SelectRowHost();
        if (usingViewport != wasViewport)
        {
          RefreshRows();
          OnIncrementalExpansionApplied(parentIdx + 1, wasWindowed: false, previousFocusedKey, key);
          SyncState();
          return true;
        }

        if (!usingViewport)
        {
          rowsPanel.Children.RemoveRange(parentIdx + 1, removeCount);
        }
        else
        {
          virtualRows.RemoveRange(parentIdx + 1, removeCount);
        }
      }

      if (previousFocusedKey != key)
      {
        RefreshNodePresentation(previousFocusedKey);
      }
      RefreshNodePresentation(key);
      OnIncrementalExpansionApplied(parentIdx + 1, wasWindowed: false, previousFocusedKey, key);
      SyncState();
      return true;
    }
  }

  private bool CollectExpandedSubtreeViews(
    IReadOnlyList<FsusTreeNode> children,
    int level,
    List<FsusTreeNodeView> destination)
  {
    var duplicateDetected = false;
    for (var i = 0; i < children.Count; i += 1)
    {
      var child = children[i];
      if (presentationSubscriptions.Add(child))
      {
        child.PresentationInvalidated += nodePresentationHandler;
      }
      if (nodesByKey.TryGetValue(child.Key, out var existing))
      {
        if (!ReferenceEquals(existing, child))
        {
          duplicateDetected = true;
        }
      }
      else
      {
        nodesByKey[child.Key] = child;
      }
      destination.Add(new FsusTreeNodeView(child, level, i + 1, children.Count));
      if (expandedKeys.Contains(child.Key) && child.Children.Count > 0)
      {
        if (CollectExpandedSubtreeViews(child.Children, level + 1, destination))
        {
          duplicateDetected = true;
        }
      }
    }
    return duplicateDetected;
  }

  public bool ToggleSelection(string key)
  {
    var node = FindNode(key);
    if (node is null || node.IsDisabled)
    {
      return false;
    }

    var previousFocusedKey = FocusedKey;
    var wasSelected = selectedKeys.Contains(key);
    var hasSelectionListener = SelectionChanged is not null;
    List<string>? added = hasSelectionListener ? new List<string>(1) : null;
    List<string>? removed = hasSelectionListener ? new List<string>(1) : null;
    string? singleRemovedKey = null;

    if (SelectionMode == FsusTreeSelectionMode.Single)
    {
      if (selectedKeys.Count == 1 && !wasSelected)
      {
        foreach (var existing in selectedKeys)
        {
          singleRemovedKey = existing;
          removed?.Add(existing);
        }
      }
      else if (selectedKeys.Count > 1 || (selectedKeys.Count == 1 && !wasSelected))
      {
        removed ??= new List<string>(selectedKeys.Count);
        foreach (var existing in selectedKeys)
        {
          if (existing != key)
          {
            removed.Add(existing);
          }
        }
      }
      if (!wasSelected || selectedKeys.Count > 1)
      {
        selectedKeys.Clear();
        selectedKeys.Add(key);
      }
      if (!wasSelected)
      {
        added?.Add(key);
      }
    }
    else if (selectedKeys.Add(key))
    {
      added?.Add(key);
    }
    else
    {
      selectedKeys.Remove(key);
      singleRemovedKey = key;
      removed?.Add(key);
    }

    FocusedKey = key;
    if (renderedRows.Count == 0 && flattenedNodes.Count > 0)
    {
      RefreshRows();
    }
    else
    {
      if (previousFocusedKey != key)
      {
        RefreshNodeSelectionFocus(previousFocusedKey);
      }
      if (removed is not null)
      {
        for (var i = 0; i < removed.Count; i += 1)
        {
          if (removed[i] != previousFocusedKey && removed[i] != key)
          {
            RefreshNodeSelectionFocus(removed[i]);
          }
        }
      }
      else if (singleRemovedKey is not null && singleRemovedKey != previousFocusedKey && singleRemovedKey != key)
      {
        RefreshNodeSelectionFocus(singleRemovedKey);
      }
      RefreshNodeSelectionFocus(key);
    }
    SyncState();
    if (hasSelectionListener)
    {
      RaiseSelectionChanged(added!, removed!);
    }
    return true;
  }

  public bool ToggleCheck(string key)
  {
    if (!Checkable || FindNode(key) is null)
    {
      return false;
    }

    var previousFocusedKey = FocusedKey;
    if (!checkedKeys.Add(key))
    {
      checkedKeys.Remove(key);
    }

    FocusedKey = key;
    if (renderedRows.Count == 0 && flattenedNodes.Count > 0)
    {
      RefreshRows();
    }
    else
    {
      if (previousFocusedKey != key)
      {
        RefreshNodePresentation(previousFocusedKey);
      }
      RefreshNodePresentation(key);
    }
    SyncState();
    return true;
  }

  public bool FocusNode(string key)
  {
    if (FindNode(key) is null)
    {
      return false;
    }

    if (FocusedKey != key)
    {
      var previousKey = FocusedKey;
      FocusedKey = key;
      RefreshNodeSelectionFocus(previousKey);
      RefreshNodeSelectionFocus(key);
    }
    SyncState();
    return true;
  }

  public bool Activate(string key, FsusTreeInteractionSource source)
  {
    var node = FindNode(key);
    if (node is null || node.IsDisabled)
    {
      return false;
    }

    var previousFocusedKey = FocusedKey;
    FocusedKey = key;
    if (renderedRows.Count == 0 && flattenedNodes.Count > 0)
    {
      RefreshRows();
    }
    else
    {
      if (previousFocusedKey != key)
      {
        RefreshNodePresentation(previousFocusedKey);
      }
      RefreshNodePresentation(key);
    }
    SyncState();
    var activation = new FsusTreeNodeActivatedEventArgs(key, source);
    NodeActivated?.Invoke(this, activation);
    return true;
  }

  public bool RequestNodeContext(string key, FsusTreeInteractionSource source)
  {
    return RequestNodeContext(key, source, anchorBounds: null);
  }

  public bool StartRename(string key, string initialValue)
  {
    var node = FindNode(key);
    if (
      ActiveInlineEdit is not null ||
      node is null ||
      node.IsDisabled ||
      string.IsNullOrEmpty(key))
    {
      return false;
    }

    ActiveInlineEdit = new FsusTreeInlineEditState(
      FsusTreeInlineEditKind.Rename,
      key,
      parentKey: null,
      initialValue)
    {
      PreviousFocusedKey = FocusedKey,
    };
    FocusedKey = key;
    PrepareRowNodes();
    RefreshRows();
    SyncState();
    AttachInlineEditPointerGuard();
    return true;
  }

  public bool StartCreate(string key, string? parentKey = null)
  {
    if (
      ActiveInlineEdit is not null ||
      string.IsNullOrEmpty(key) ||
      FindNode(key) is not null ||
      (parentKey is not null && FindNode(parentKey) is not { IsDisabled: false }))
    {
      return false;
    }

    var previousFocusedKey = FocusedKey;
    if (parentKey is not null)
    {
      expandedKeys.Add(parentKey);
    }

    ActiveInlineEdit = new FsusTreeInlineEditState(
      FsusTreeInlineEditKind.Create,
      key,
      parentKey,
      string.Empty)
    {
      PreviousFocusedKey = previousFocusedKey,
    };
    FocusedKey = key;
    RefreshView();
    AttachInlineEditPointerGuard();
    return true;
  }

  public bool CommitInlineEdit()
  {
    var edit = ActiveInlineEdit;
    if (edit is null)
    {
      return false;
    }

    var args = new FsusTreeInlineEditCommitEventArgs(
      edit.Kind,
      edit.Key,
      edit.ParentKey,
      edit.Text);
    InlineEditCommitRequested?.Invoke(this, args);
    if (!string.IsNullOrWhiteSpace(args.ValidationError))
    {
      edit.ValidationError = args.ValidationError;
      edit.SelectAllOnFocus = false;
      RefreshRows();
      SyncState();
      return false;
    }

    ActiveInlineEdit = null;
    DetachInlineEditPointerGuard();
    nodesByKey.Clear();
    FocusedKey = FindNode(edit.Key) is not null
      ? edit.Key
      : ResolveInlineEditReturnFocus(edit);
    RefreshView();
    return true;
  }

  public bool CancelInlineEdit() =>
    CancelInlineEdit(FsusTreeInlineEditCancelReason.Programmatic);

  private bool RequestNodeContext(
    string key,
    FsusTreeInteractionSource source,
    Rect? anchorBounds)
  {
    var node = FindNode(key);
    if (node is null || node.IsDisabled)
    {
      return false;
    }

    if (usingViewport && anchorBounds is null && NodeAnchorBoundsResolver is null &&
        renderedRows.TryGetValue(key, out var anchorRow) && !anchorRow.GetVisualAncestors().Contains(this))
    {
      requireLegacyRowGeometry = true;
      RefreshRows();
      UpdateLayout();
    }
    var resolvedAnchorBounds = anchorBounds ?? ResolveNodeAnchorBounds(key);
    FocusNode(key);
    if (!selectedKeys.Contains(key))
    {
      ToggleSelection(key);
    }

    RaiseEvent(new FsusTreeNodeContextEventArgs(
      key,
      node,
      source,
      resolvedAnchorBounds));
    return true;
  }

  public async ValueTask<bool> LoadChildrenAsync(string key)
  {
    if (ChildrenLoader is null)
    {
      return false;
    }

    var node = FindNode(key);
    if (node is null)
    {
      return false;
    }

    if (loadCancellation is not null)
    {
      LastLoadCanceled = true;
      loadCancellation.Cancel();
    }

    using var cancellation = new CancellationTokenSource();
    loadCancellation = cancellation;
    var version = ++loadVersion;

    RaiseLazyLoadState(key, FsusTreeLazyLoadState.Started);
    try
    {
      var children = await ChildrenLoader(node, cancellation.Token);
      if (cancellation.IsCancellationRequested || version != loadVersion)
      {
        RaiseLazyLoadState(key, FsusTreeLazyLoadState.Canceled);
        return false;
      }

      node.Children.Clear();
      foreach (var child in children)
      {
        node.Children.Add(child);
      }

      node.HasLazyChildren = false;
      expandedKeys.Add(node.Key);
      RefreshView();
      RaiseLazyLoadState(key, FsusTreeLazyLoadState.Completed);
      return true;
    }
    catch (OperationCanceledException)
    {
      RaiseLazyLoadState(key, FsusTreeLazyLoadState.Canceled);
      return false;
    }
    catch (Exception exception)
    {
      RaiseLazyLoadState(key, FsusTreeLazyLoadState.Failed, exception);
      throw;
    }
    finally
    {
      if (ReferenceEquals(loadCancellation, cancellation))
      {
        loadCancellation = null;
      }
    }
  }

  public FsusTreeNodeState GetNodeState(string key)
  {
    var view = TryGetFlattenedIndex(key, out var idx) && idx >= 0 && idx < flattenedNodes.Count
      ? flattenedNodes[idx]
      : null;
    var node = view?.Node ?? FindNode(key);
    var expandedState = node is null || (node.Children.Count == 0 && !node.HasLazyChildren)
      ? "leaf"
      : expandedKeys.Contains(key)
        ? "expanded"
        : "collapsed";
    return new FsusTreeNodeState(
      key,
      selectedKeys.Contains(key),
      checkedKeys.Contains(key),
      expandedState,
      view is null ? 0 : view.Level,
      view is null ? 0 : view.Position,
      view is null ? 0 : view.SetSize);
  }

  protected ValueTask<bool> HandleKeyAsync(Key key)
  {
    if (flattenedNodes.Count == 0)
    {
      return ValueTask.FromResult(false);
    }

    var index = TryGetFlattenedIndex(FocusedKey, out var foundIndex) ? foundIndex : 0;
    switch (key)
    {
      case Key.Down:
      {
        var previousKey = FocusedKey;
        var nextKey = flattenedNodes[Math.Min(flattenedNodes.Count - 1, index + 1)].Node.Key;
        FocusedKey = nextKey;
        if (renderedRows.Count == 0)
        {
          RefreshRows();
        }
        else if (previousKey != nextKey)
        {
          RefreshNodeSelectionFocus(previousKey);
          RefreshNodeSelectionFocus(nextKey);
        }
        SyncState();
        return ValueTask.FromResult(true);
      }
      case Key.Up:
      {
        var previousKey = FocusedKey;
        var nextKey = flattenedNodes[Math.Max(0, index - 1)].Node.Key;
        FocusedKey = nextKey;
        if (renderedRows.Count == 0)
        {
          RefreshRows();
        }
        else if (previousKey != nextKey)
        {
          RefreshNodeSelectionFocus(previousKey);
          RefreshNodeSelectionFocus(nextKey);
        }
        SyncState();
        return ValueTask.FromResult(true);
      }
      case Key.Enter:
        return ValueTask.FromResult(Activate(FocusedKey, FsusTreeInteractionSource.Keyboard));
      case Key.Right:
        return ValueTask.FromResult(GestureExpand(
          FocusedKey,
          FsusTreeInteractionSource.Keyboard));
      case Key.Left:
        return ValueTask.FromResult(GestureCollapse(
          FocusedKey,
          FsusTreeInteractionSource.Keyboard));
      case Key.Space:
        return ValueTask.FromResult(ToggleSelection(FocusedKey));
      default:
        return ValueTask.FromResult(false);
    }
  }

  protected FsusTreeNode? FindNode(string key)
  {
    if (string.IsNullOrEmpty(key))
    {
      return null;
    }
    if (flattenedIndexByKey.TryGetValue(key, out var idx) &&
      idx >= 0 &&
      idx < flattenedIndexDirtyFrom &&
      idx < flattenedNodes.Count &&
      flattenedNodes[idx].Node.Key == key)
    {
      return flattenedNodes[idx].Node;
    }
    if (nodesByKey.TryGetValue(key, out var indexed) && indexed.Key == key)
    {
      return indexed;
    }
    return FindNode(Nodes, key);
  }

  protected override void OnKeyDown(KeyEventArgs e)
  {
    base.OnKeyDown(e);
    if (e.Handled || flattenedNodes.Count == 0)
    {
      return;
    }

    var contextRequested = e.Key switch
    {
      Key.F10 when e.KeyModifiers.HasFlag(KeyModifiers.Shift) => true,
      Key.Apps => true,
      _ => false,
    };

    if (contextRequested &&
      RequestNodeContext(FocusedKey, FsusTreeInteractionSource.Keyboard))
    {
      e.Handled = true;
      return;
    }

    e.Handled = HandleKeyAsync(e.Key).GetAwaiter().GetResult();
  }

  protected override void OnAttachedToVisualTree(VisualTreeAttachmentEventArgs e)
  {
    base.OnAttachedToVisualTree(e);
    if (viewportDetached && !AncestorStampsEqual(verifiedAncestors, CaptureAncestorStamp()) && !RevalidateTranslatedAncestorStamp())
    {
      fullEffectiveViewport = false;
      boundedViewport = false;
      lastEffectiveViewport = default;
      verifiedAncestors = [];
    }
    viewportDetached = false;
    AttachInlineEditPointerGuard();
    InvalidateMeasure();
  }

  protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
  {
    DetachInlineEditPointerGuard();
    viewportDetached = true;
    var version = ++detachVersion;
    Dispatcher.UIThread.Post(() =>
    {
      if (viewportDetached && version == detachVersion)
      {
        fullEffectiveViewport = false;
        boundedViewport = false;
        lastEffectiveViewport = default;
        verifiedAncestors = [];
      }
    }, DispatcherPriority.Loaded);
    base.OnDetachedFromVisualTree(e);
  }

  private Rect ResolveNodeAnchorBounds(string key) =>
    NodeAnchorBoundsResolver?.Invoke(key) ??
    (renderedRows.TryGetValue(key, out var row)
      ? new Rect(row.TranslatePoint(default, this) ?? default, row.Bounds.Size)
      : new Rect(0, 0, 0, 0));

  private bool GestureExpand(string key, FsusTreeInteractionSource source)
  {
    if (!Expand(key))
    {
      return false;
    }

    ExpansionChanged?.Invoke(this, new FsusTreeExpansionChangedEventArgs(
      key,
      true,
      source));
    return true;
  }

  private bool GestureCollapse(string key, FsusTreeInteractionSource source)
  {
    if (!Collapse(key))
    {
      return false;
    }

    ExpansionChanged?.Invoke(this, new FsusTreeExpansionChangedEventArgs(
      key,
      false,
      source));
    return true;
  }

  private bool GestureToggleExpansion(string key, FsusTreeInteractionSource source) =>
    expandedKeys.Contains(key)
      ? GestureCollapse(key, source)
      : GestureExpand(key, source);

  private bool IsExpandable(FsusTreeNode node) =>
    node.Children.Count > 0 ||
    node.HasLazyChildren ||
    ActiveInlineEdit is
    {
      Kind: FsusTreeInlineEditKind.Create,
      ParentKey: var parentKey,
    } && parentKey == node.Key;
}
