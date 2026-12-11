using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Controls.Templates;
using Avalonia.Input;
using Avalonia.Threading;
using System.Collections.ObjectModel;
using System.Globalization;

namespace FsusUI.Avalonia.Controls;

public enum FsusVirtualSizeMode
{
  Fixed,
  Variable,
}

public enum FsusVirtualListState
{
  Ready,
  Loading,
  Error,
}

public sealed record FsusVirtualWindow(int StartIndex, int Count);

public sealed record FsusVirtualListItem(int Index, string Key, object? Content);

public sealed record FsusRealizedVirtualItem(
  int Index,
  string Key,
  double Offset,
  double Size,
  int ContainerId);

public sealed record FsusVirtualAnchor(string Key, int Index, double Offset);

public sealed record FsusVirtualListBudget(
  int RealizedContainers,
  int RetainedMeasurements,
  double ScrollLatencyMs,
  double MemoryKb);

public sealed record FsusVirtualListBudgetResult(
  int RealizedContainerCount,
  int RetainedMeasurementCount,
  FsusVirtualListBudget Budget)
{
  public bool WithinBudget =>
    RealizedContainerCount <= Budget.RealizedContainers &&
    RetainedMeasurementCount <= Budget.RetainedMeasurements;
}

public delegate ValueTask<IReadOnlyList<FsusVirtualListItem>> FsusVirtualListSourceProvider(
  FsusVirtualWindow window,
  CancellationToken cancellationToken);

public class FsusVirtualList : ContentControl
{
  private static readonly string[] StateClasses =
  [
    "fsus-ready",
    "fsus-empty",
    "fsus-loading",
    "fsus-error",
  ];

  private readonly Dictionary<int, double> measurementCache = [];
  private readonly Queue<int> measurementOrder = [];
  private readonly List<FsusRealizedVirtualItem> realizedItems = [];
  private readonly List<FsusVirtualListItem> loadedItems = [];
  private readonly Dictionary<int, FsusVirtualListItem> loadedItemsByIndex = [];
  private readonly Dictionary<int, FsusVirtualListItemContainer> realizedContainers = [];
  private readonly Dictionary<int, FsusRealizedVirtualItem> realizedItemsByIndex = [];
  private readonly List<KeyValuePair<int, FsusVirtualListItemContainer>> staleContainersScratch = [];
  private readonly List<int> missingIndicesScratch = [];
  private readonly HashSet<int> missingIndicesSetScratch = [];
  private readonly HashSet<int> retainedIndicesScratch = [];
  private readonly Dictionary<int, string> retainedItemKeys = [];
  private readonly Queue<FsusVirtualListItemContainer> containerPool = [];
  private readonly FsusVariableSizeIndex variableSizeIndex = new();
  private readonly Canvas itemHost = new();
  private readonly ScrollViewer scrollViewer = new();
  private CancellationTokenSource? loadCancellation;
  private int loadVersion;
  private int layoutVersion;
  private int lastBoundLayoutVersion = -1;
  private int lastStartIndex = -1;
  private int lastEndIndex = -1;
  private FsusVirtualSizeMode lastBoundSizeMode = FsusVirtualSizeMode.Fixed;
  private double lastBoundFixedItemSize = double.NaN;
  private IDataTemplate? lastBoundTemplate;
  private int nextContainerId;
  private int previousItemCount;
  private double scrollOffset;
  private FsusVirtualListState state = FsusVirtualListState.Ready;
  private string? lastAutomationName;
  private string? lastAutomationStatus;
  private string? lastAutoStatusStateName;
  private int lastAutoStatusItemCount = -1;
  private int lastAutoStatusFocusedIndex = -1;
  private string? lastStateName;
  private bool lastVirtualized;
  private bool lastVariableSize;
  private bool stateClassesInitialized;
  private bool controlTypeInitialized;
  private bool isApplyingScroll;
  private Func<int, string>? previousItemKeyProvider;
  private Func<int, object?>? previousItemProvider;
  private FsusVirtualListSourceProvider? previousSourceProvider;

  public FsusVirtualList()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-virtual-list");
    Focusable = true;
    scrollViewer.Content = itemHost;
    scrollViewer.ScrollChanged += (_, _) =>
    {
      if (isApplyingScroll)
      {
        return;
      }

      scrollOffset = Math.Max(0d, scrollViewer.Offset.Y);
      if (scrollViewer.Viewport.Height > 0)
      {
        ViewportSize = scrollViewer.Viewport.Height;
      }
      RefreshWindow(updateScrollViewer: false, reconcileIdentities: false, isPureScroll: true);
    };
    Content = scrollViewer;
    SyncState();
  }

  public string? AccessibleName { get; set; }
  public int ItemCount { get; set; }
  public double FixedItemSize { get; set; } = 32d;
  public double ViewportSize { get; set; } = 320d;
  public int Overscan { get; set; } = 2;
  public int FocusedIndex { get; private set; }
  public FsusVirtualSizeMode SizeMode { get; set; } = FsusVirtualSizeMode.Fixed;
  public Func<int, string>? ItemKeyProvider { get; set; }
  public Func<int, object?>? ItemProvider { get; set; }
  public IDataTemplate? ItemTemplate { get; set; }
  public FsusVirtualListSourceProvider? SourceProvider { get; set; }
  public FsusVirtualListBudget VirtualizationBudget { get; set; } = new(
    RealizedContainers: 64,
    RetainedMeasurements: 2048,
    ScrollLatencyMs: 8d,
    MemoryKb: 512d);
  public string LoadingText { get; set; } = "Loading items";
  public string EmptyText { get; set; } = "No items";
  public string ErrorText { get; set; } = "Unable to load items";
  public string? ErrorMessage { get; set; }
  public string AnchorKey { get; private set; } = string.Empty;
  public bool LastLoadCanceled { get; private set; }
  public int ContainerPoolLimit { get; set; } = 64;
  public int LoadedWindowLimit { get; set; } = 256;

  public FsusVirtualListState State
  {
    get => state;
    set
    {
      state = value;
      SyncState();
    }
  }

  public double ScrollOffset
  {
    get => scrollOffset;
    private set => scrollOffset = Math.Max(0d, value);
  }

  public bool IsVirtualized => ItemCount > realizedItems.Count;
  public int RealizedContainerCount => realizedContainers.Count;
  public int RealizedVisualCount => itemHost.Children.Count;
  public int RecycledContainerCount { get; private set; }
  public int CreatedContainerCount { get; private set; }
  public int DiscardedContainerCount { get; private set; }
  public int ContainerPoolCount => containerPool.Count;
  public int RetainedMeasurementCount => measurementCache.Count;
  public int LastIndexLookupSteps { get; private set; }
  public int LastOffsetLookupSteps { get; private set; }
  public int AutomationUpdateCount { get; private set; }
  public Canvas VisualHost => itemHost;
  public ScrollViewer ScrollHost => scrollViewer;
  public IReadOnlyList<FsusRealizedVirtualItem> RealizedItems => realizedItems;
  public IReadOnlyList<FsusVirtualListItem> LoadedItems => loadedItems;
  public IReadOnlyCollection<FsusVirtualListItemContainer> RealizedContainers => realizedContainers.Values;
  internal Action<FsusVirtualListItemContainer, int>? ContainerPrepared { get; set; }
  internal Action<FsusVirtualListItemContainer>? ContainerRecycled { get; set; }
  internal Func<int, object?, object?>? RecyclingItemProvider { get; set; }
  public string DisplayText =>
    State switch
    {
      FsusVirtualListState.Loading => LoadingText,
      FsusVirtualListState.Error => string.IsNullOrWhiteSpace(ErrorMessage) ? ErrorText : ErrorMessage!,
      _ when ItemCount == 0 => EmptyText,
      _ => string.Empty,
    };

  public void RefreshWindow() => RefreshWindow(updateScrollViewer: true, isPureScroll: false);

  private void RefreshWindow(
    bool updateScrollViewer,
    int? restoreFocusIndex = null,
    bool reconcileIdentities = true,
    bool isPureScroll = false)
  {
    int? reconciledFocusIndex = null;
    var reconciled = reconcileIdentities && ReconcileItemIdentities(out reconciledFocusIndex);
    if (reconciled)
    {
      layoutVersion++;
      restoreFocusIndex = reconciledFocusIndex ?? restoreFocusIndex;
      updateScrollViewer = true;
    }
    if (restoreFocusIndex is int targetIndex && targetIndex >= 0 && targetIndex < ItemCount)
    {
      var top = ResolveOffset(targetIndex);
      if (top + GetResolvedSize(targetIndex) <= ScrollOffset || top >= ScrollOffset + ViewportSize)
      {
        ScrollOffset = top;
      }
    }
    FocusedIndex = Math.Clamp(FocusedIndex, 0, Math.Max(0, ItemCount - 1));
    ScrollOffset = Math.Min(ScrollOffset, Math.Max(0d, ResolveTotalSize() - ViewportSize));
    if (ItemCount <= 0)
    {
      if (realizedItems.Count > 0)
      {
        CancelPendingLoad();
        loadedItems.Clear();
        loadedItemsByIndex.Clear();
        measurementCache.Clear();
        measurementOrder.Clear();
      }
      RecycleAllContainers();
      realizedItems.Clear();
      realizedItemsByIndex.Clear();
      lastStartIndex = -1;
      lastEndIndex = -1;
      if (itemHost.Height != 0) itemHost.Height = 0;
      AnchorKey = string.Empty;
      ApplyScrollOffset();
      RememberItemKeys();
      SyncState();
      return;
    }

    EnsureVariableIndex();
    var visibleCount = ResolveVisibleCount();
    var anchorIndex = ResolveIndexFromOffset(ScrollOffset);
    var startIndex = Math.Clamp(anchorIndex - Overscan, 0, Math.Max(0, ItemCount - visibleCount));
    var endIndex = Math.Min(ItemCount, startIndex + visibleCount);

    var canReuseBoundContainers =
      isPureScroll &&
      !reconciled &&
      lastBoundLayoutVersion == layoutVersion &&
      lastStartIndex >= 0 &&
      previousItemCount == ItemCount &&
      lastBoundSizeMode == SizeMode &&
      lastBoundFixedItemSize == FixedItemSize &&
      ReferenceEquals(previousItemKeyProvider, ItemKeyProvider) &&
      ReferenceEquals(previousItemProvider, ItemProvider) &&
      ReferenceEquals(previousSourceProvider, SourceProvider) &&
      ReferenceEquals(lastBoundTemplate, ItemTemplate);

    if (canReuseBoundContainers &&
      startIndex == lastStartIndex &&
      endIndex == lastEndIndex &&
      realizedContainers.Count == endIndex - startIndex &&
      realizedItems.Count == endIndex - startIndex)
    {
      var fastTotalSize = ResolveTotalSize();
      if (itemHost.Height != fastTotalSize) itemHost.Height = fastTotalSize;
      var fastMinWidth = Math.Max(1d, Bounds.Width);
      if (itemHost.MinWidth != fastMinWidth) itemHost.MinWidth = fastMinWidth;
      if (restoreFocusIndex is int fastFocused && realizedContainers.TryGetValue(fastFocused, out var fastFocusedContainer))
      {
        fastFocusedContainer.Focus();
      }
      if (updateScrollViewer)
      {
        ApplyScrollOffset();
      }
      SyncState();
      return;
    }

    staleContainersScratch.Clear();
    foreach (var pair in realizedContainers)
    {
      if (pair.Key < startIndex || pair.Key >= endIndex)
      {
        staleContainersScratch.Add(pair);
      }
    }
    missingIndicesScratch.Clear();
    missingIndicesSetScratch.Clear();
    for (var index = startIndex; index < endIndex; index++)
    {
      if (!realizedContainers.ContainsKey(index))
      {
        missingIndicesScratch.Add(index);
        missingIndicesSetScratch.Add(index);
      }
    }

    var reboundCount = Math.Min(staleContainersScratch.Count, missingIndicesScratch.Count);
    for (var position = 0; position < reboundCount; position++)
    {
      var stale = staleContainersScratch[position];
      realizedContainers.Remove(stale.Key);
      realizedItemsByIndex.Remove(stale.Key);
      realizedContainers[missingIndicesScratch[position]] = stale.Value;
      RecycledContainerCount++;
    }
    for (var position = reboundCount; position < staleContainersScratch.Count; position++)
    {
      var stale = staleContainersScratch[position];
      realizedContainers.Remove(stale.Key);
      realizedItemsByIndex.Remove(stale.Key);
      itemHost.Children.Remove(stale.Value);
      RecycleContainer(stale.Value);
    }
    for (var position = reboundCount; position < missingIndicesScratch.Count; position++)
    {
      var container = AcquireContainer();
      realizedContainers[missingIndicesScratch[position]] = container;
      itemHost.Children.Add(container);
    }

    realizedItems.Clear();
    if (!canReuseBoundContainers)
    {
      realizedItemsByIndex.Clear();
    }
    var runningOffset = startIndex < endIndex ? ResolveOffset(startIndex) : 0d;
    for (var index = startIndex; index < endIndex; index++)
    {
      var size = GetResolvedSize(index);
      var offset = runningOffset;
      runningOffset += size;
      var container = realizedContainers[index];
      if (canReuseBoundContainers &&
        !missingIndicesSetScratch.Contains(index) &&
        realizedItemsByIndex.TryGetValue(index, out var existingRealized) &&
        existingRealized.ContainerId == container.ContainerId &&
        existingRealized.Offset == offset &&
        existingRealized.Size == size)
      {
        realizedItems.Add(existingRealized);
        continue;
      }

      var item = ResolveItem(index, container.Content);
      container.Bind(item, ItemTemplate, size);
      ContainerPrepared?.Invoke(container, index);
      if (Canvas.GetTop(container) != offset) Canvas.SetTop(container, offset);
      if (Canvas.GetLeft(container) != 0d) Canvas.SetLeft(container, 0d);
      var realized = new FsusRealizedVirtualItem(
        index,
        item.Key,
        offset,
        size,
        container.ContainerId);
      realizedItems.Add(realized);
      realizedItemsByIndex[index] = realized;
    }

    lastStartIndex = startIndex;
    lastEndIndex = endIndex;
    lastBoundLayoutVersion = layoutVersion;
    lastBoundSizeMode = SizeMode;
    lastBoundFixedItemSize = FixedItemSize;
    lastBoundTemplate = ItemTemplate;

    var totalSize = ResolveTotalSize();
    if (itemHost.Height != totalSize) itemHost.Height = totalSize;
    var minWidth = Math.Max(1d, Bounds.Width);
    if (itemHost.MinWidth != minWidth) itemHost.MinWidth = minWidth;
    if (!reconcileIdentities &&
      ItemKeyProvider is not null &&
      previousItemCount == ItemCount &&
      ReferenceEquals(previousItemKeyProvider, ItemKeyProvider) &&
      ReferenceEquals(previousItemProvider, ItemProvider) &&
      ReferenceEquals(previousSourceProvider, SourceProvider))
    {
      for (var i = 0; i < staleContainersScratch.Count; i += 1)
      {
        var staleKey = staleContainersScratch[i].Key;
        if (staleKey != FocusedIndex &&
          !realizedContainers.ContainsKey(staleKey) &&
          !measurementCache.ContainsKey(staleKey) &&
          !loadedItemsByIndex.ContainsKey(staleKey))
        {
          retainedItemKeys.Remove(staleKey);
        }
      }
      for (var i = 0; i < realizedItems.Count; i += 1)
      {
        var realized = realizedItems[i];
        retainedItemKeys[realized.Index] = realized.Key;
      }
      if (FocusedIndex >= 0 && FocusedIndex < ItemCount && !retainedItemKeys.ContainsKey(FocusedIndex))
      {
        retainedItemKeys[FocusedIndex] = ResolveKey(FocusedIndex);
      }
    }
    else
    {
      RememberItemKeys();
    }
    // Restoring focus can request scrolling against the previous layout.
    // Apply the preserved anchor after that request.
    if (restoreFocusIndex is int focusedIndex && realizedContainers.TryGetValue(focusedIndex, out var focusedContainer))
    {
      focusedContainer.Focus();
    }
    if (updateScrollViewer)
    {
      ApplyScrollOffset();
    }

    SyncState();
  }

  private void RememberItemKeys()
  {
    previousItemCount = ItemCount;
    previousItemKeyProvider = ItemKeyProvider;
    previousItemProvider = ItemProvider;
    previousSourceProvider = SourceProvider;
    retainedItemKeys.Clear();
    if (ItemKeyProvider is null)
    {
      return;
    }

    retainedIndicesScratch.Clear();
    foreach (var index in realizedContainers.Keys)
    {
      retainedIndicesScratch.Add(index);
    }
    foreach (var index in measurementCache.Keys)
    {
      retainedIndicesScratch.Add(index);
    }
    foreach (var index in loadedItemsByIndex.Keys)
    {
      retainedIndicesScratch.Add(index);
    }
    retainedIndicesScratch.Add(FocusedIndex);

    foreach (var index in retainedIndicesScratch)
    {
      if (index >= 0 && index < ItemCount)
      {
        retainedItemKeys[index] = ResolveKey(index);
      }
    }
  }

  private bool ReconcileItemIdentities(out int? restoreFocusIndex)
  {
    restoreFocusIndex = null;
    if (ItemKeyProvider is null ||
      ItemCount <= 0 ||
      retainedItemKeys.Count == 0 ||
      (measurementCache.Count == 0 && retainedItemKeys.Count == 0 && FocusedIndex < 0))
    {
      return false;
    }
    FsusVirtualListItemContainer? focused = null;
    foreach (var container in realizedContainers.Values)
    {
      if (container.IsKeyboardFocusWithin)
      {
        focused = container;
        break;
      }
    }
    var providerReplaced = !ReferenceEquals(previousItemKeyProvider, ItemKeyProvider) ||
      !ReferenceEquals(previousItemProvider, ItemProvider) ||
      !ReferenceEquals(previousSourceProvider, SourceProvider);
    // Provider rebuilds preserve the viewport independently of keyboard focus.
    // Unfocused growth through unchanged providers still requires insertion notification.
    if (ItemCount > previousItemCount && focused is null && !providerReplaced)
    {
      return false;
    }
    var hasMismatch = false;
    foreach (var pair in retainedItemKeys)
    {
      if (pair.Key >= ItemCount || !string.Equals(ResolveKey(pair.Key), pair.Value, StringComparison.Ordinal))
      {
        hasMismatch = true;
        break;
      }
    }
    if (!hasMismatch)
    {
      return false;
    }

    FsusRealizedVirtualItem? anchor = null;
    for (var i = 0; i < realizedItems.Count; i += 1)
    {
      var item = realizedItems[i];
      if (item.Offset <= ScrollOffset && item.Offset + item.Size > ScrollOffset)
      {
        anchor = item;
        break;
      }
    }
    var remaining = new HashSet<string>(retainedItemKeys.Count, StringComparer.Ordinal);
    foreach (var value in retainedItemKeys.Values)
    {
      remaining.Add(value);
    }
    var indices = new Dictionary<string, int>(remaining.Count, StringComparer.Ordinal);
    for (var index = 0; index < ItemCount && remaining.Count > 0; index++)
    {
      var key = ResolveKey(index);
      if (remaining.Remove(key))
      {
        indices[key] = index;
      }
    }

    int? FindSurvivor(int index) =>
      retainedItemKeys.TryGetValue(index, out var key) && indices.TryGetValue(key, out var nextIndex)
        ? nextIndex
        : null;

    CancelPendingLoad();
    var measurements = new List<(int Index, double Size)>(measurementCache.Count);
    foreach (var index in measurementOrder)
    {
      if (measurementCache.TryGetValue(index, out var size) && FindSurvivor(index) is int nextIndex)
      {
        measurements.Add((nextIndex, size));
      }
    }
    measurementCache.Clear();
    measurementOrder.Clear();
    for (var i = 0; i < measurements.Count; i += 1)
    {
      var (index, size) = measurements[i];
      measurementCache[index] = size;
      measurementOrder.Enqueue(index);
    }
    variableSizeIndex.Ensure(0, FixedItemSize, measurementCache);
    EnsureVariableIndex();

    var loaded = new List<(FsusVirtualListItem Item, int Index)>(loadedItems.Count);
    for (var i = 0; i < loadedItems.Count; i += 1)
    {
      var item = loadedItems[i];
      if (FindSurvivor(item.Index) is int nextIndex)
      {
        loaded.Add((item, nextIndex));
      }
    }
    loadedItems.Clear();
    loadedItemsByIndex.Clear();
    for (var i = 0; i < loaded.Count; i += 1)
    {
      var (item, index) = loaded[i];
      var shifted = item with { Index = index };
      loadedItems.Add(shifted);
      loadedItemsByIndex[index] = shifted;
    }

    FocusedIndex = FindSurvivor(FocusedIndex) ?? FocusedIndex;
    if (anchor is not null && FindSurvivor(anchor.Index) is int anchorIndex)
    {
      ScrollOffset += ResolveOffset(anchorIndex) - anchor.Offset;
      AnchorKey = anchor.Key;
    }
    restoreFocusIndex = focused is null ? null : FindSurvivor(focused.Index);
    return true;
  }

  public void ScrollToIndex(int index)
  {
    FocusedIndex = Math.Clamp(index, 0, Math.Max(0, ItemCount - 1));
    ScrollOffset = ResolveOffset(FocusedIndex);
    RefreshWindow(updateScrollViewer: true, reconcileIdentities: true, isPureScroll: true);
    if (realizedContainers.TryGetValue(FocusedIndex, out var container))
    {
      container.Focus();
    }
  }

  public void ScrollToOffset(double offset)
  {
    ScrollOffset = Math.Min(Math.Max(0d, offset), Math.Max(0d, ResolveTotalSize() - ViewportSize));
    RefreshWindow(updateScrollViewer: true, reconcileIdentities: true, isPureScroll: true);
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);
    if (change.Property == BoundsProperty && Bounds.Width > 0)
    {
      SyncRealizedWidth();
    }
  }

  public void SetMeasuredSize(int index, double size)
  {
    if (index < 0)
    {
      return;
    }

    EnsureVariableIndex();
    var nextSize = Math.Max(1d, size);
    var previousSize = GetResolvedSize(index);
    var anchorIndex = ResolveIndexFromOffset(ScrollOffset);
    var anchorOffset = ResolveOffset(anchorIndex);
    if (!measurementCache.ContainsKey(index))
    {
      measurementOrder.Enqueue(index);
    }
    measurementCache[index] = nextSize;
    layoutVersion++;
    variableSizeIndex.Update(index, previousSize, nextSize);
    TrimMeasurementCache();
    if (ItemKeyProvider is not null && index < ItemCount && measurementCache.ContainsKey(index))
    {
      retainedItemKeys[index] = ResolveKey(index);
    }
    if (SizeMode == FsusVirtualSizeMode.Variable)
    {
      ScrollOffset += ResolveOffset(anchorIndex) - anchorOffset;
      RefreshWindow();
    }
    else if (realizedContainers.ContainsKey(index))
    {
      RefreshWindow();
    }
  }

  public double GetResolvedSize(int index) =>
    SizeMode == FsusVirtualSizeMode.Variable && measurementCache.TryGetValue(index, out var size)
      ? size
      : Math.Max(1d, FixedItemSize);

  public FsusVirtualAnchor CaptureAnchor()
  {
    var index = ResolveIndexFromOffset(ScrollOffset);
    // The provider may already contain inserted data; realized keys still describe
    // the viewport before its mutation notification.
    var key = string.Empty;
    if (ItemCount > 0)
    {
      key = realizedItemsByIndex.TryGetValue(index, out var existing)
        ? existing.Key
        : ResolveKey(index);
    }
    var anchor = new FsusVirtualAnchor(key, index, ScrollOffset);
    AnchorKey = anchor.Key;
    return anchor;
  }

  public void AdjustForItemsInsertedBeforeAnchor(
    FsusVirtualAnchor anchor,
    int insertedCount,
    double insertedSize)
  {
    AnchorKey = anchor.Key;
    ScrollOffset = anchor.Offset + Math.Max(0, insertedCount) * Math.Max(1d, insertedSize);
    RefreshWindow();
  }

  public void NotifyItemsInserted(int index, int insertedCount)
  {
    if (insertedCount <= 0)
    {
      return;
    }

    var anchor = CaptureAnchor();
    var hadItems = ItemCount > 0;
    int? actualFocusIndex = null;
    foreach (var container in realizedContainers.Values)
    {
      if (container.IsKeyboardFocusWithin)
      {
        actualFocusIndex = container.Index;
        break;
      }
    }
    CancelPendingLoad();
    loadedItemsByIndex.Clear();
    for (var position = 0; position < loadedItems.Count; position++)
    {
      var item = loadedItems[position];
      if (item.Index >= index)
      {
        item = item with { Index = item.Index + insertedCount };
        loadedItems[position] = item;
      }
      loadedItemsByIndex[item.Index] = item;
    }
    var newLimit = ItemCount + insertedCount;
    var shifted = new List<KeyValuePair<int, double>>(measurementCache.Count);
    foreach (var pair in measurementCache)
    {
      var shiftedKey = pair.Key >= index ? pair.Key + insertedCount : pair.Key;
      if (shiftedKey < newLimit)
      {
        shifted.Add(new KeyValuePair<int, double>(shiftedKey, pair.Value));
      }
    }
    measurementCache.Clear();
    measurementOrder.Clear();
    for (var i = 0; i < shifted.Count; i++)
    {
      var (measuredIndex, measuredSize) = shifted[i];
      measurementCache[measuredIndex] = measuredSize;
      measurementOrder.Enqueue(measuredIndex);
    }

    ItemCount += insertedCount;
    layoutVersion++;
    variableSizeIndex.Ensure(ItemCount, FixedItemSize, measurementCache);
    if (hadItems && index <= anchor.Index)
    {
      ScrollOffset = anchor.Offset + insertedCount * Math.Max(1d, FixedItemSize);
    }
    if (hadItems && index <= FocusedIndex)
    {
      FocusedIndex = Math.Min(ItemCount - 1, FocusedIndex + insertedCount);
    }
    if (actualFocusIndex is int focusIndex && index <= focusIndex)
    {
      actualFocusIndex += insertedCount;
    }
    RefreshWindow(updateScrollViewer: true, restoreFocusIndex: actualFocusIndex, reconcileIdentities: false);
  }

  protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
  {
    CancelPendingLoad();
    base.OnDetachedFromVisualTree(e);
  }

  private void CancelPendingLoad()
  {
    if (loadCancellation is not null)
    {
      LastLoadCanceled = true;
      loadVersion++;
      loadCancellation.Cancel();
      State = FsusVirtualListState.Ready;
    }
  }

  public async ValueTask<bool> LoadWindowAsync()
  {
    if (SourceProvider is null)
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
    State = FsusVirtualListState.Loading;

    try
    {
      var items = await SourceProvider(
        new FsusVirtualWindow(
          realizedItems.Count > 0 ? realizedItems[0].Index : 0,
          Math.Max(1, realizedItems.Count == 0 ? ResolveVisibleCount() : realizedItems.Count)),
        cancellation.Token);
      if (cancellation.IsCancellationRequested || version != loadVersion)
      {
        return false;
      }

      var bound = Math.Min(items.Count, Math.Max(1, LoadedWindowLimit));
      var boundedItems = new FsusVirtualListItem[bound];
      for (var i = 0; i < bound; i += 1)
      {
        boundedItems[i] = items[i];
      }
      await CommitOnUiThreadAsync(() =>
      {
        if (cancellation.IsCancellationRequested || version != loadVersion)
        {
          return;
        }
        loadedItems.Clear();
        loadedItems.AddRange(boundedItems);
        loadedItemsByIndex.Clear();
        foreach (var item in boundedItems)
        {
          loadedItemsByIndex[item.Index] = item;
        }
        State = FsusVirtualListState.Ready;
        layoutVersion++;
        RefreshWindow();
      });
      return !cancellation.IsCancellationRequested && version == loadVersion;
    }
    catch (OperationCanceledException)
    {
      return false;
    }
    catch (Exception error)
    {
      if (cancellation.IsCancellationRequested || version != loadVersion)
      {
        return false;
      }
      ErrorMessage = error.Message;
      State = FsusVirtualListState.Error;
      return false;
    }
    finally
    {
      if (ReferenceEquals(loadCancellation, cancellation))
      {
        loadCancellation = null;
      }
    }
  }

  public FsusVirtualListBudgetResult EvaluateBudget() =>
    new(RealizedContainerCount, RetainedMeasurementCount, VirtualizationBudget);

  protected ValueTask<bool> HandleKeyAsync(Key key)
  {
    if (ItemCount <= 0)
    {
      return ValueTask.FromResult(false);
    }

    if (key == Key.Down)
    {
      ScrollToIndex(Math.Min(ItemCount - 1, FocusedIndex + 1));
      return ValueTask.FromResult(true);
    }

    if (key == Key.Up)
    {
      ScrollToIndex(Math.Max(0, FocusedIndex - 1));
      return ValueTask.FromResult(true);
    }

    return ValueTask.FromResult(false);
  }

  private int ResolveVisibleCount()
  {
    var count = (int)Math.Ceiling(ViewportSize / Math.Max(1d, FixedItemSize));
    if (SizeMode == FsusVirtualSizeMode.Variable && ItemCount > 0)
    {
      var start = ResolveIndexFromOffset(ScrollOffset);
      var end = ResolveIndexFromOffset(ScrollOffset + ViewportSize);
      count = end - start + (ResolveOffset(end) < ScrollOffset + ViewportSize ? 1 : 0);
    }
    return Math.Min(ItemCount, Math.Max(1, count + Math.Max(0, Overscan)));
  }

  private int ResolveIndexFromOffset(double offset)
  {
    if (SizeMode == FsusVirtualSizeMode.Fixed)
    {
      return Math.Clamp((int)Math.Floor(offset / Math.Max(1d, FixedItemSize)), 0, Math.Max(0, ItemCount - 1));
    }

    EnsureVariableIndex();
    var index = variableSizeIndex.FindIndex(offset);
    LastIndexLookupSteps = variableSizeIndex.LastLookupSteps;
    return index;
  }

  private double ResolveOffset(int index)
  {
    if (SizeMode == FsusVirtualSizeMode.Fixed)
    {
      return Math.Max(0, index) * Math.Max(1d, FixedItemSize);
    }

    EnsureVariableIndex();
    var offset = variableSizeIndex.PrefixSize(index);
    LastOffsetLookupSteps = variableSizeIndex.LastLookupSteps;
    return offset;
  }

  private string ResolveKey(int index) =>
    ItemKeyProvider?.Invoke(index) ?? index.ToString(CultureInfo.InvariantCulture);

  private FsusVirtualListItem ResolveItem(int index, object? existingContent) =>
    loadedItemsByIndex.TryGetValue(index, out var loaded)
      ? loaded
      : new FsusVirtualListItem(
          index,
          ResolveKey(index),
          RecyclingItemProvider is not null
            ? RecyclingItemProvider(index, existingContent)
            : ItemProvider?.Invoke(index) ?? $"Item {index + 1}");

  private FsusVirtualListItemContainer AcquireContainer()
  {
    if (containerPool.TryDequeue(out var recycled))
    {
      RecycledContainerCount++;
      return recycled;
    }

    CreatedContainerCount++;
    return new FsusVirtualListItemContainer(++nextContainerId);
  }

  private void RecycleContainer(FsusVirtualListItemContainer container)
  {
    ContainerRecycled?.Invoke(container);
    container.Recycle();
    if (containerPool.Count < Math.Max(0, ContainerPoolLimit))
    {
      containerPool.Enqueue(container);
    }
    else
    {
      DiscardedContainerCount++;
    }
  }

  private void RecycleAllContainers()
  {
    foreach (var container in realizedContainers.Values)
    {
      itemHost.Children.Remove(container);
      RecycleContainer(container);
    }
    realizedContainers.Clear();
  }

  private void EnsureVariableIndex()
  {
    if (SizeMode != FsusVirtualSizeMode.Variable)
    {
      return;
    }
    variableSizeIndex.Ensure(ItemCount, FixedItemSize, measurementCache);
  }

  private double ResolveTotalSize()
  {
    if (SizeMode == FsusVirtualSizeMode.Fixed)
    {
      return Math.Max(0, ItemCount) * Math.Max(1d, FixedItemSize);
    }

    EnsureVariableIndex();
    return variableSizeIndex.TotalSize;
  }

  private void TrimMeasurementCache()
  {
    var limit = Math.Max(0, VirtualizationBudget.RetainedMeasurements);
    while (measurementCache.Count > limit && measurementOrder.TryDequeue(out var index))
    {
      if (measurementCache.Remove(index, out var size))
      {
        variableSizeIndex.Update(index, size, FixedItemSize);
        if (index != FocusedIndex && !realizedContainers.ContainsKey(index) && !loadedItemsByIndex.ContainsKey(index))
        {
          retainedItemKeys.Remove(index);
        }
      }
    }
  }

  private void ApplyScrollOffset()
  {
    isApplyingScroll = true;
    try
    {
      scrollViewer.Offset = new Vector(scrollViewer.Offset.X, ScrollOffset);
    }
    finally
    {
      isApplyingScroll = false;
    }
  }

  private void SyncRealizedWidth()
  {
    var width = Math.Max(1d, Bounds.Width);
    itemHost.MinWidth = width;
    foreach (var container in realizedContainers.Values)
    {
      container.Width = width;
    }
  }

  private static async Task CommitOnUiThreadAsync(Action action)
  {
    if (
      Application.Current?.ApplicationLifetime is null ||
      Dispatcher.UIThread.CheckAccess())
    {
      action();
      return;
    }

    await Dispatcher.UIThread.InvokeAsync(action);
  }

  private void SyncState()
  {
    var stateName = EffectiveStateName();
    if (!string.Equals(lastStateName, stateName, StringComparison.Ordinal))
    {
      var targetClass = stateName switch
      {
        "loading" => StateClasses[2],
        "error" => StateClasses[3],
        "empty" => StateClasses[1],
        _ => StateClasses[0],
      };
      for (var i = 0; i < StateClasses.Length; i += 1)
      {
        if (!ReferenceEquals(StateClasses[i], targetClass))
        {
          FsusComponentClasses.Ensure(this, StateClasses[i], false);
        }
      }
      FsusComponentClasses.Ensure(this, targetClass, true);
      lastStateName = stateName;
    }

    var isVirtualized = IsVirtualized;
    if (!stateClassesInitialized || lastVirtualized != isVirtualized)
    {
      lastVirtualized = isVirtualized;
      FsusComponentClasses.Ensure(this, "fsus-virtualized", isVirtualized);
    }
    var isVariableSize = SizeMode == FsusVirtualSizeMode.Variable;
    if (!stateClassesInitialized || lastVariableSize != isVariableSize)
    {
      lastVariableSize = isVariableSize;
      FsusComponentClasses.Ensure(this, "fsus-variable-size", isVariableSize);
    }
    stateClassesInitialized = true;
    var automationName = FsusComponentClasses.ResolveName(AccessibleName, ItemCount);
    if (!string.Equals(lastAutomationName, automationName, StringComparison.Ordinal))
    {
      AutomationProperties.SetName(this, automationName);
      lastAutomationName = automationName;
      AutomationUpdateCount++;
    }
    if (!controlTypeInitialized || AutomationProperties.GetControlTypeOverride(this) != AutomationControlType.List)
    {
      controlTypeInitialized = true;
      AutomationProperties.SetControlTypeOverride(this, AutomationControlType.List);
      AutomationUpdateCount++;
    }
    if (lastAutoStatusItemCount != ItemCount ||
      lastAutoStatusFocusedIndex != FocusedIndex ||
      !string.Equals(lastAutoStatusStateName, stateName, StringComparison.Ordinal))
    {
      lastAutoStatusItemCount = ItemCount;
      lastAutoStatusFocusedIndex = FocusedIndex;
      lastAutoStatusStateName = stateName;
      var automationStatus = $"{stateName}, {ItemCount.ToString(CultureInfo.InvariantCulture)} items, focus {(FocusedIndex + 1).ToString(CultureInfo.InvariantCulture)} of {Math.Max(1, ItemCount).ToString(CultureInfo.InvariantCulture)}";
      if (!string.Equals(lastAutomationStatus, automationStatus, StringComparison.Ordinal))
      {
        AutomationProperties.SetItemStatus(this, automationStatus);
        lastAutomationStatus = automationStatus;
        AutomationUpdateCount++;
      }
    }
  }

  private string EffectiveStateName() =>
    State switch
    {
      FsusVirtualListState.Loading => "loading",
      FsusVirtualListState.Error => "error",
      _ when ItemCount == 0 => "empty",
      _ => "ready",
    };
}
