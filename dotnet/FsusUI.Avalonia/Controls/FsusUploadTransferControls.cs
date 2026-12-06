using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Controls.Templates;
using Avalonia.Input;
using Avalonia.Layout;
using Avalonia.VisualTree;
using System.Collections.ObjectModel;
using System.Globalization;

namespace FsusUI.Avalonia.Controls;

public enum FsusUploadItemStatus
{
  Queued,
  Uploading,
  Success,
  Error,
}

public sealed class FsusUploadItem(
  string fileName,
  long sizeBytes,
  string contentType)
{
  public Guid Id { get; } = Guid.NewGuid();
  public string FileName { get; } = fileName;
  public long SizeBytes { get; } = sizeBytes;
  public string ContentType { get; } = contentType;
  public FsusUploadItemStatus Status { get; internal set; } = FsusUploadItemStatus.Queued;
  public double Progress { get; internal set; }
  public string? ErrorMessage { get; internal set; }
  public int RetryCount { get; internal set; }
  public string RemoveActionName => $"Remove {FileName}";
}

public class FsusUpload : ContentControl
{
  private readonly IndexedUploadItemCollection items = new();
  private int errorCount;
  private int uploadingCount;
  private bool isDisabled;

  public FsusUpload()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-upload");
    SyncState();
  }

  public string? AccessibleName { get; set; }
  public Collection<FsusUploadItem> Items => items;
  public bool IsConfirmRemoveRequired { get; set; }
  public Func<FsusUploadItem, string?>? ValidateItem { get; set; }
  public FsusComponentSize Size { get; set; } = FsusComponentSize.Md;

  public bool IsDisabled
  {
    get => isDisabled;
    set
    {
      isDisabled = value;
      SyncState();
    }
  }

  private void ApplyStatusTransition(FsusUploadItem item, FsusUploadItemStatus nextStatus)
  {
    var prev = item.Status;
    if (prev == nextStatus) return;
    if (prev == FsusUploadItemStatus.Error) errorCount -= 1;
    else if (prev == FsusUploadItemStatus.Uploading) uploadingCount -= 1;
    item.Status = nextStatus;
    if (nextStatus == FsusUploadItemStatus.Error) errorCount += 1;
    else if (nextStatus == FsusUploadItemStatus.Uploading) uploadingCount += 1;
  }

  public FsusUploadItem? AddItem(
    string fileName,
    long sizeBytes,
    string contentType)
  {
    if (IsDisabled)
    {
      return null;
    }

    var item = new FsusUploadItem(fileName, sizeBytes, contentType);
    var validationMessage = ValidateItem?.Invoke(item);
    if (!string.IsNullOrWhiteSpace(validationMessage))
    {
      item.Status = FsusUploadItemStatus.Error;
      item.ErrorMessage = validationMessage;
    }

    items.Add(item);
    if (item.Status == FsusUploadItemStatus.Error) errorCount += 1;
    else if (item.Status == FsusUploadItemStatus.Uploading) uploadingCount += 1;
    SyncState();
    return item;
  }

  public bool SetProgress(Guid itemId, double progress)
  {
    var item = FindItem(itemId);
    if (item is null || item.Status == FsusUploadItemStatus.Error)
    {
      return false;
    }

    item.Progress = Math.Clamp(progress, 0d, 1d);
    ApplyStatusTransition(
      item,
      item.Progress >= 1d
        ? FsusUploadItemStatus.Success
        : FsusUploadItemStatus.Uploading);
    item.ErrorMessage = null;
    SyncState();
    return true;
  }

  public bool MarkError(Guid itemId, string message)
  {
    var item = FindItem(itemId);
    if (item is null)
    {
      return false;
    }

    ApplyStatusTransition(item, FsusUploadItemStatus.Error);
    item.ErrorMessage = message;
    SyncState();
    return true;
  }

  public bool Retry(Guid itemId)
  {
    var item = FindItem(itemId);
    if (item is null || item.Status != FsusUploadItemStatus.Error)
    {
      return false;
    }

    item.RetryCount++;
    ApplyStatusTransition(item, FsusUploadItemStatus.Queued);
    item.Progress = 0d;
    item.ErrorMessage = null;
    SyncState();
    return true;
  }

  public bool RemoveItem(Guid itemId, bool confirmed = false)
  {
    if (IsConfirmRemoveRequired && !confirmed)
    {
      return false;
    }

    var item = FindItem(itemId);
    if (item is null)
    {
      return false;
    }

    if (item.Status == FsusUploadItemStatus.Error) errorCount -= 1;
    else if (item.Status == FsusUploadItemStatus.Uploading) uploadingCount -= 1;
    items.Remove(item);
    SyncState();
    return true;
  }

  private FsusUploadItem? FindItem(Guid itemId) => items.FindById(itemId);

  private void SyncState()
  {
    var count = items.Count;
    int errors;
    bool uploading;
    if (items.ExternalMutationOccurred)
    {
      errors = 0;
      var up = 0;
      for (var i = 0; i < count; i += 1)
      {
        var st = items[i].Status;
        if (st == FsusUploadItemStatus.Error) errors += 1;
        else if (st == FsusUploadItemStatus.Uploading) up += 1;
      }
      errorCount = errors;
      uploadingCount = up;
      items.ExternalMutationOccurred = false;
      uploading = up > 0;
    }
    else
    {
      errors = errorCount;
      uploading = uploadingCount > 0;
    }

    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-empty", count == 0);
    FsusComponentClasses.Ensure(this, "fsus-disabled", IsDisabled);
    Classes.Set("fsus-has-errors", errors > 0);
    Classes.Set("fsus-uploading", uploading);
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(AccessibleName, count));
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.List);
    AutomationProperties.SetItemStatus(
      this,
      $"{count.ToString(CultureInfo.InvariantCulture)} files, {errors.ToString(CultureInfo.InvariantCulture)} errors");
  }

  private sealed class IndexedUploadItemCollection : Collection<FsusUploadItem>
  {
    private readonly Dictionary<Guid, FsusUploadItem> byId = [];
    public bool ExternalMutationOccurred;

    public FsusUploadItem? FindById(Guid id) => byId.TryGetValue(id, out var found) ? found : null;

    protected override void InsertItem(int index, FsusUploadItem item)
    {
      base.InsertItem(index, item);
      if (item is not null) byId[item.Id] = item;
    }

    protected override void RemoveItem(int index)
    {
      var existing = this[index];
      base.RemoveItem(index);
      byId.Remove(existing.Id);
    }

    protected override void SetItem(int index, FsusUploadItem item)
    {
      var existing = this[index];
      base.SetItem(index, item);
      byId.Remove(existing.Id);
      if (item is not null) byId[item.Id] = item;
      ExternalMutationOccurred = true;
    }

    protected override void ClearItems()
    {
      base.ClearItems();
      byId.Clear();
      ExternalMutationOccurred = true;
    }
  }
}

public sealed class FsusTransferItem(
  object? value,
  string label)
{
  private bool isDisabled;
  public object? Value { get; } = value;
  public string Label { get; } = label;
  public bool IsDisabled
  {
    get => isDisabled;
    set
    {
      if (isDisabled == value) return;
      isDisabled = value;
      DisabledChanged?.Invoke(this, EventArgs.Empty);
    }
  }

  internal event EventHandler? DisabledChanged;
}

public class FsusTransfer : ContentControl
{
  private readonly List<FsusTransferItem> filteredLeftItems = [];
  private readonly List<FsusTransferItem> filteredRightItems = [];
  private readonly Dictionary<object, FsusTransferItem> leftByValue = [];
  private FsusTransferItem? leftNullItem;
  private readonly Dictionary<object, FsusTransferItem> rightByValue = [];
  private FsusTransferItem? rightNullItem;
  private readonly HashSet<CheckBox> liveSourceRows = [];
  private readonly HashSet<CheckBox> liveTargetRows = [];
  private int cachedSourceCount = -1;
  private int cachedSourceItemsCount = -1;
  private int cachedSourceTargetCount = -1;
  private readonly List<FsusTransferItem> virtualizedLeftItems = [];
  private readonly List<object?> targetValues = [];
  private readonly HashSet<object?> targetValueSet = [];
  private readonly List<object?> selectedLeftValues = [];
  private readonly HashSet<object?> selectedLeftValueSet = [];
  private readonly List<object?> selectedRightValues = [];
  private readonly HashSet<object?> selectedRightValueSet = [];
  private readonly ReadOnlyCollection<object?> targetValuesReadOnly;
  private readonly ReadOnlyCollection<object?> selectedLeftValuesReadOnly;
  private readonly ReadOnlyCollection<object?> selectedRightValuesReadOnly;
  private readonly ReadOnlyCollection<FsusTransferItem> filteredLeftItemsReadOnly;
  private readonly ReadOnlyCollection<FsusTransferItem> filteredRightItemsReadOnly;
  private readonly ReadOnlyCollection<FsusTransferItem> virtualizedLeftItemsReadOnly;
  private readonly ListBox sourceList = new();
  private readonly ListBox targetList = new();
  private readonly FsusButton moveRight = new();
  private readonly FsusButton moveLeft = new();
  private readonly TextBox filter = new();
  private readonly Grid defaultView = new();
  private readonly HashSet<FsusTransferItem> observedSelections = [];
  private bool isFilterable;
  private bool isViewAttached;

  public FsusTransfer()
  {
    targetValuesReadOnly = targetValues.AsReadOnly();
    selectedLeftValuesReadOnly = selectedLeftValues.AsReadOnly();
    selectedRightValuesReadOnly = selectedRightValues.AsReadOnly();
    filteredLeftItemsReadOnly = filteredLeftItems.AsReadOnly();
    filteredRightItemsReadOnly = filteredRightItems.AsReadOnly();
    virtualizedLeftItemsReadOnly = virtualizedLeftItems.AsReadOnly();
    FsusComponentClasses.SetBaseClasses(this, "fsus-transfer");
    Focusable = true;
    InitializeDefaultView();
    SyncState();
  }

  public string? AccessibleName { get; set; }
  public Collection<FsusTransferItem> Items { get; } = [];
  public bool IsFilterable
  {
    get => isFilterable;
    set
    {
      if (isFilterable == value) return;
      isFilterable = value;
      SyncState();
    }
  }
  public string FilterText { get; private set; } = string.Empty;
  public int HighlightedLeftIndex { get; private set; } = -1;
  public int VirtualizationThreshold { get; set; } = 250;
  public int VisibleItemLimit { get; set; } = 40;
  public int VirtualizedLeftStartIndex { get; private set; }
  public bool IsVirtualized { get; private set; }
  public int EstimatedRetainedItemControls => IsVirtualized ? VirtualizedLeftItems.Count + FilteredRightItems.Count + 8 : SourceCount + TargetValues.Count;
  public int SourceCount => CountSourceItems();
  public IReadOnlyList<object?> TargetValues => targetValuesReadOnly;
  public IReadOnlyList<object?> SelectedLeftValues => selectedLeftValuesReadOnly;
  public IReadOnlyList<object?> SelectedRightValues => selectedRightValuesReadOnly;
  public IReadOnlyList<FsusTransferItem> FilteredLeftItems => filteredLeftItemsReadOnly;
  public IReadOnlyList<FsusTransferItem> FilteredRightItems => filteredRightItemsReadOnly;
  public IReadOnlyList<FsusTransferItem> VirtualizedLeftItems => virtualizedLeftItemsReadOnly;

  private int CountSourceItems()
  {
    if (cachedSourceCount >= 0 &&
      cachedSourceItemsCount == Items.Count &&
      cachedSourceTargetCount == targetValueSet.Count)
    {
      return cachedSourceCount;
    }
    var count = 0;
    for (var i = 0; i < Items.Count; i += 1)
    {
      if (!targetValueSet.Contains(Items[i].Value))
      {
        count += 1;
      }
    }
    cachedSourceCount = count;
    cachedSourceItemsCount = Items.Count;
    cachedSourceTargetCount = targetValueSet.Count;
    return count;
  }

  private FsusTransferItem? FindLeftByValue(object? value) =>
    value is null ? leftNullItem : leftByValue.TryGetValue(value, out var found) ? found : null;

  private FsusTransferItem? FindRightByValue(object? value) =>
    value is null ? rightNullItem : rightByValue.TryGetValue(value, out var found) ? found : null;

  public void RefreshLists()
  {
    RebuildFilteredLists();
    SyncState();
  }

  public void ApplyFilter(string query)
  {
    FilterText = query ?? string.Empty;
    if (filter.Text != FilterText)
    {
      filter.Text = FilterText;
    }
    RebuildFilteredLists();
    SyncState();
  }

  public bool ToggleLeftSelection(object? value)
  {
    if (!IsEffectivelyEnabled)
    {
      return false;
    }

    var item = FindLeftByValue(value);
    if (item is null || item.IsDisabled)
    {
      return false;
    }

    ToggleValue(selectedLeftValues, selectedLeftValueSet, value);
    SyncState();
    return true;
  }

  public bool ToggleRightSelection(object? value)
  {
    if (!IsEffectivelyEnabled)
    {
      return false;
    }

    var item = FindRightByValue(value);
    if (item is null || item.IsDisabled)
    {
      return false;
    }

    ToggleValue(selectedRightValues, selectedRightValueSet, value);
    SyncState();
    return true;
  }

  public bool MoveSelectedRight()
  {
    if (!IsEffectivelyEnabled)
    {
      return false;
    }

    var moved = false;
    for (var i = 0; i < filteredLeftItems.Count; i += 1)
    {
      var item = filteredLeftItems[i];
      if (
        selectedLeftValueSet.Contains(item.Value) &&
        !item.IsDisabled &&
        targetValueSet.Add(item.Value))
      {
        targetValues.Add(item.Value);
        moved = true;
      }
    }

    selectedLeftValues.Clear();
    selectedLeftValueSet.Clear();
    RebuildFilteredLists();
    SyncState();
    return moved;
  }

  public bool MoveSelectedLeft()
  {
    if (!IsEffectivelyEnabled)
    {
      return false;
    }

    var before = targetValues.Count;
    var movableRightValues = new HashSet<object?>();
    for (var i = 0; i < filteredRightItems.Count; i += 1)
    {
      var item = filteredRightItems[i];
      if (!item.IsDisabled && selectedRightValueSet.Contains(item.Value))
      {
        movableRightValues.Add(item.Value);
      }
    }
    if (movableRightValues.Count > 0)
    {
      targetValues.RemoveAll(value => movableRightValues.Contains(value));
      foreach (var removed in movableRightValues)
      {
        targetValueSet.Remove(removed);
      }
    }
    selectedRightValues.Clear();
    selectedRightValueSet.Clear();
    RebuildFilteredLists();
    SyncState();
    return targetValues.Count != before;
  }

  public void ScrollLeftTo(int startIndex)
  {
    var maxStart = Math.Max(0, filteredLeftItems.Count - Math.Max(1, VisibleItemLimit));
    VirtualizedLeftStartIndex = Math.Clamp(startIndex, 0, maxStart);
    RebuildVirtualizedLeft();
    if (filteredLeftItems.Count > 0)
    {
      sourceList.ScrollIntoView(VirtualizedLeftStartIndex);
    }
    SyncState();
  }

  protected ValueTask<bool> HandleKeyAsync(Key key)
  {
    if (!IsEffectivelyEnabled)
    {
      return ValueTask.FromResult(false);
    }

    RefreshIfNeeded();
    if (key == Key.Down)
    {
      return ValueTask.FromResult(MoveHighlight(1));
    }

    if (key == Key.Up)
    {
      return ValueTask.FromResult(MoveHighlight(-1));
    }

    if (key == Key.Space && HighlightedLeftIndex >= 0 && HighlightedLeftIndex < filteredLeftItems.Count)
    {
      return ValueTask.FromResult(ToggleLeftSelection(filteredLeftItems[HighlightedLeftIndex].Value));
    }

    if (key == Key.Enter)
    {
      return ValueTask.FromResult(MoveSelectedRight());
    }

    return ValueTask.FromResult(false);
  }

  protected override void OnKeyDown(KeyEventArgs e)
  {
    base.OnKeyDown(e);
    if (IsFocused && !e.Handled && HandleKeyAsync(e.Key).GetAwaiter().GetResult())
    {
      e.Handled = true;
    }
  }

  protected override void OnAttachedToVisualTree(VisualTreeAttachmentEventArgs e)
  {
    base.OnAttachedToVisualTree(e);
    isViewAttached = true;
    selectionSubscriptionsDirty = true;
    SyncState();
  }

  protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
  {
    isViewAttached = false;
    foreach (var item in observedSelections)
    {
      item.DisabledChanged -= OnSelectedItemDisabledChanged;
    }
    observedSelections.Clear();
    base.OnDetachedFromVisualTree(e);
  }

  private void OnSelectedItemDisabledChanged(object? sender, EventArgs e) => SyncState();

  private readonly HashSet<FsusTransferItem> desiredSelectionsScratch = [];
  private readonly List<FsusTransferItem> removedSelectionsScratch = [];
  private bool selectionSubscriptionsDirty = true;

  private void SyncSelectedItemSubscriptions()
  {
    if (!isViewAttached || !selectionSubscriptionsDirty) return;
    selectionSubscriptionsDirty = false;
    desiredSelectionsScratch.Clear();
    if (selectedLeftValueSet.Count > 0 || selectedRightValueSet.Count > 0)
    {
      var foundAll = true;
      for (var i = 0; i < selectedLeftValues.Count; i += 1)
      {
        var val = selectedLeftValues[i];
        var item = val is null ? leftNullItem : leftByValue.TryGetValue(val, out var found) ? found : null;
        if (item is not null) desiredSelectionsScratch.Add(item);
        else foundAll = false;
      }
      for (var i = 0; i < selectedRightValues.Count; i += 1)
      {
        var val = selectedRightValues[i];
        var item = val is null ? rightNullItem : rightByValue.TryGetValue(val, out var found) ? found : null;
        if (item is not null) desiredSelectionsScratch.Add(item);
        else foundAll = false;
      }
      if (!foundAll)
      {
        for (var i = 0; i < Items.Count; i += 1)
        {
          var item = Items[i];
          if (selectedLeftValueSet.Contains(item.Value) || selectedRightValueSet.Contains(item.Value))
          {
            desiredSelectionsScratch.Add(item);
          }
        }
      }
    }
    if (observedSelections.Count > 0)
    {
      removedSelectionsScratch.Clear();
      foreach (var item in observedSelections)
      {
        if (!desiredSelectionsScratch.Contains(item))
        {
          removedSelectionsScratch.Add(item);
        }
      }
      for (var i = 0; i < removedSelectionsScratch.Count; i += 1)
      {
        var item = removedSelectionsScratch[i];
        item.DisabledChanged -= OnSelectedItemDisabledChanged;
        observedSelections.Remove(item);
      }
      removedSelectionsScratch.Clear();
    }
    foreach (var item in desiredSelectionsScratch)
    {
      if (observedSelections.Add(item))
      {
        item.DisabledChanged += OnSelectedItemDisabledChanged;
      }
    }
    desiredSelectionsScratch.Clear();
  }

  private void RefreshIfNeeded()
  {
    if (filteredLeftItems.Count == 0 && Items.Count > 0)
    {
      RefreshLists();
    }
  }

  private void RebuildFilteredLists()
  {
    selectionSubscriptionsDirty = true;
    filteredLeftItems.Clear();
    filteredRightItems.Clear();
    leftByValue.Clear();
    leftNullItem = null;
    rightByValue.Clear();
    rightNullItem = null;
    var srcCount = 0;
    for (var i = 0; i < Items.Count; i += 1)
    {
      var item = Items[i];
      var inTarget = targetValueSet.Contains(item.Value);
      if (!inTarget)
      {
        srcCount += 1;
      }
      if (!MatchesFilter(item))
      {
        continue;
      }

      if (inTarget)
      {
        filteredRightItems.Add(item);
        if (item.Value is null) rightNullItem ??= item;
        else rightByValue.TryAdd(item.Value, item);
      }
      else
      {
        filteredLeftItems.Add(item);
        if (item.Value is null) leftNullItem ??= item;
        else leftByValue.TryAdd(item.Value, item);
      }
    }
    cachedSourceCount = srcCount;
    cachedSourceItemsCount = Items.Count;
    cachedSourceTargetCount = targetValueSet.Count;

    HighlightedLeftIndex = FindFirstEnabledIndex(filteredLeftItems);
    IsVirtualized = filteredLeftItems.Count > VirtualizationThreshold;
    VirtualizedLeftStartIndex = 0;
    RebuildVirtualizedLeft();
    RefreshViewItems();
  }

  private void InitializeDefaultView()
  {
    sourceList.Classes.Add("fsus-transfer-list");
    targetList.Classes.Add("fsus-transfer-list");
    filter.Classes.Add("fsus-transfer-filter");
    sourceList.ItemTemplate = new FuncDataTemplate<FsusTransferItem>((item, _) => CreateRow(item, true), supportsRecycling: false);
    targetList.ItemTemplate = new FuncDataTemplate<FsusTransferItem>((item, _) => CreateRow(item, false), supportsRecycling: false);
    AutomationProperties.SetName(sourceList, "Source items");
    AutomationProperties.SetName(targetList, "Target items");
    AutomationProperties.SetName(moveRight, "Move selected right");
    AutomationProperties.SetName(moveLeft, "Move selected left");
    AutomationProperties.SetName(filter, "Filter items");
    filter.PlaceholderText = "Filter items";
    moveRight.Content = "→";
    moveLeft.Content = "←";
    moveRight.Click += (_, _) => MoveSelectedRight();
    moveLeft.Click += (_, _) => MoveSelectedLeft();
    filter.TextChanged += (_, _) => ApplyFilter(filter.Text ?? string.Empty);

    var source = new DockPanel();
    DockPanel.SetDock(filter, Dock.Top);
    source.Children.Add(filter);
    source.Children.Add(sourceList);
    var actions = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
    actions.Children.Add(moveRight);
    actions.Children.Add(moveLeft);
    defaultView.ColumnDefinitions = new ColumnDefinitions("*,Auto,*");
    Grid.SetColumn(source, 0);
    Grid.SetColumn(actions, 1);
    Grid.SetColumn(targetList, 2);
    defaultView.Children.Add(source);
    defaultView.Children.Add(actions);
    defaultView.Children.Add(targetList);
    Content = defaultView;
    RefreshViewItems();
  }

  private CheckBox CreateRow(FsusTransferItem? item, bool source)
  {
    if (item is null)
    {
      return new CheckBox { IsVisible = false };
    }
    var row = new CheckBox { Content = item.Label, Tag = item, IsEnabled = !item.IsDisabled };
    row.Classes.Add("fsus-transfer-row");
    var selectedSet = source ? selectedLeftValueSet : selectedRightValueSet;
    row.IsChecked = selectedSet.Contains(item.Value);
    row.PropertyChanged += (_, change) =>
    {
      if (change.Property != ToggleButton.IsCheckedProperty) return;
      var isSelected = selectedSet.Contains(item.Value);
      if (isSelected != (row.IsChecked == true))
      {
        if (source) ToggleLeftSelection(item.Value);
        else ToggleRightSelection(item.Value);
      }
    };
    EventHandler disabledChanged = (_, _) =>
    {
      row.IsEnabled = !item.IsDisabled;
      SyncState();
    };
    var liveRows = source ? liveSourceRows : liveTargetRows;
    row.AttachedToVisualTree += (_, _) =>
    {
      liveRows.Add(row);
      item.DisabledChanged += disabledChanged;
      row.IsEnabled = !item.IsDisabled;
    };
    row.DetachedFromVisualTree += (_, _) =>
    {
      liveRows.Remove(row);
      item.DisabledChanged -= disabledChanged;
    };
    return row;
  }

  private void RefreshViewItems()
  {
    sourceList.ItemsSource = filteredLeftItems.ToArray();
    targetList.ItemsSource = filteredRightItems.ToArray();
  }

  private void RebuildVirtualizedLeft()
  {
    virtualizedLeftItems.Clear();
    if (!IsVirtualized)
    {
      virtualizedLeftItems.AddRange(filteredLeftItems);
      return;
    }

    var start = VirtualizedLeftStartIndex;
    var end = Math.Min(filteredLeftItems.Count, start + Math.Max(1, VisibleItemLimit));
    for (var i = start; i < end; i += 1)
    {
      virtualizedLeftItems.Add(filteredLeftItems[i]);
    }
  }

  private bool MatchesFilter(FsusTransferItem item) =>
    string.IsNullOrWhiteSpace(FilterText) ||
    item.Label.Contains(FilterText, StringComparison.OrdinalIgnoreCase) ||
    (item.Value?.ToString() ?? string.Empty).Contains(FilterText, StringComparison.OrdinalIgnoreCase);

  private bool MoveHighlight(int delta)
  {
    if (filteredLeftItems.Count == 0)
    {
      return false;
    }

    var current = HighlightedLeftIndex < 0 ? -1 : HighlightedLeftIndex;
    for (var step = 0; step < filteredLeftItems.Count; step++)
    {
      current = (current + delta + filteredLeftItems.Count) % filteredLeftItems.Count;
      if (!filteredLeftItems[current].IsDisabled)
      {
        HighlightedLeftIndex = current;
        sourceList.SelectedIndex = current;
        sourceList.ScrollIntoView(current);
        SyncState();
        return true;
      }
    }

    return false;
  }

  private static int FindFirstEnabledIndex(IReadOnlyList<FsusTransferItem> items)
  {
    for (var index = 0; index < items.Count; index++)
    {
      if (!items[index].IsDisabled)
      {
        return index;
      }
    }

    return -1;
  }

  private void ToggleValue(List<object?> values, HashSet<object?> valueSet, object? value)
  {
    selectionSubscriptionsDirty = true;
    if (!valueSet.Add(value))
    {
      valueSet.Remove(value);
      for (var i = 0; i < values.Count; i += 1)
      {
        if (ValuesEqual(values[i], value))
        {
          values.RemoveAt(i);
          break;
        }
      }
      return;
    }

    values.Add(value);
  }

  private static bool HasMovableSelectionByLookup(
    List<object?> selectedValues,
    Dictionary<object, FsusTransferItem> byValue,
    FsusTransferItem? nullItem)
  {
    for (var i = 0; i < selectedValues.Count; i += 1)
    {
      var val = selectedValues[i];
      var item = val is null ? nullItem : byValue.TryGetValue(val, out var found) ? found : null;
      if (item is not null && !item.IsDisabled)
      {
        return true;
      }
    }
    return false;
  }

  private void SyncState()
  {
    SyncSelectedItemSubscriptions();
    FsusComponentClasses.Ensure(this, "fsus-filterable", IsFilterable);
    FsusComponentClasses.Ensure(this, "fsus-filtered", !string.IsNullOrWhiteSpace(FilterText));
    FsusComponentClasses.Ensure(this, "fsus-has-target", TargetValues.Count > 0);
    FsusComponentClasses.Ensure(this, "fsus-virtualized", IsVirtualized);
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(AccessibleName, TargetValues.Count));
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.List);
    AutomationProperties.SetItemStatus(
      this,
      $"{SourceCount.ToString(CultureInfo.InvariantCulture)} source, {TargetValues.Count.ToString(CultureInfo.InvariantCulture)} target");
    filter.IsVisible = IsFilterable;
    moveRight.IsEnabled = HasMovableSelectionByLookup(selectedLeftValues, leftByValue, leftNullItem);
    moveLeft.IsEnabled = HasMovableSelectionByLookup(selectedRightValues, rightByValue, rightNullItem);
    foreach (var row in liveSourceRows)
    {
      if (row.Tag is FsusTransferItem item)
      {
        row.IsEnabled = !item.IsDisabled;
        row.IsChecked = selectedLeftValueSet.Contains(item.Value);
      }
    }
    foreach (var row in liveTargetRows)
    {
      if (row.Tag is FsusTransferItem item)
      {
        row.IsEnabled = !item.IsDisabled;
        row.IsChecked = selectedRightValueSet.Contains(item.Value);
      }
    }
  }

  private static bool ValuesEqual(object? first, object? second) =>
    EqualityComparer<object?>.Default.Equals(first, second);
}
