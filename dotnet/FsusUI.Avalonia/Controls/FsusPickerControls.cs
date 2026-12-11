using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Automation.Provider;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Controls.Primitives.PopupPositioning;
using Avalonia.Data;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.VisualTree;
using FsusUI.Avalonia.Overlay;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.ObjectModel;
using System.Collections.Specialized;
using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Reflection;

namespace FsusUI.Avalonia.Controls;

public sealed class FsusPickerSelectionChangedEventArgs(
  IReadOnlyList<object?> oldValue,
  IReadOnlyList<object?> newValue) : EventArgs
{
  public IReadOnlyList<object?> OldValue { get; } = oldValue;
  public IReadOnlyList<object?> NewValue { get; } = newValue;
}

public class FsusOption : ContentControl
{
  public object? Value { get; set; }
  public string Label { get; set; } = string.Empty;
  public bool IsDisabled { get; set; }
  public string? GroupLabel { get; internal set; }
  internal FsusSelect? ParentSelect { get; set; }

  private bool hasSyncedState;
  private bool lastSyncedSelected;
  private bool lastSyncedHighlighted;
  private bool lastSyncedDisabled;
  private string? lastSyncedLabel;

  public FsusOption()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-option");
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.ListItem);
  }

  internal void SyncState(bool selected, bool highlighted)
  {
    if (hasSyncedState &&
      lastSyncedSelected == selected &&
      lastSyncedHighlighted == highlighted &&
      lastSyncedDisabled == IsDisabled &&
      ReferenceEquals(lastSyncedLabel, Label) &&
      (Content is not null || string.IsNullOrEmpty(Label)))
    {
      return;
    }
    var disabled = IsDisabled;
    var isFirst = !hasSyncedState;
    hasSyncedState = true;
    lastSyncedSelected = selected;
    lastSyncedHighlighted = highlighted;
    lastSyncedDisabled = disabled;
    lastSyncedLabel = Label;

    if (Content is null && !string.IsNullOrEmpty(Label))
    {
      Content = Label;
    }
    if (!isFirst || selected)
    {
      FsusComponentClasses.Ensure(this, "fsus-selected", selected);
    }
    if (!isFirst || highlighted)
    {
      FsusComponentClasses.Ensure(this, "fsus-highlighted", highlighted);
    }
    if (!isFirst || disabled)
    {
      FsusComponentClasses.Ensure(this, "fsus-disabled", disabled);
    }
    if (IsEnabled != !disabled)
    {
      IsEnabled = !disabled;
    }
    if (IsHitTestVisible != !disabled)
    {
      IsHitTestVisible = !disabled;
    }
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(Label, Content));
    AutomationProperties.SetItemStatus(
      this,
      selected
        ? (disabled ? "selected disabled" : "selected")
        : (disabled ? "available disabled" : "available"));
  }

  protected override AutomationPeer OnCreateAutomationPeer() =>
    new FsusOptionAutomationPeer(this);

  private sealed class FsusOptionAutomationPeer(FsusOption owner)
    : ControlAutomationPeer(owner), ISelectionItemProvider
  {
    public bool IsSelected => owner.ParentSelect?.IsValueSelected(owner.Value) == true;

    public ISelectionProvider SelectionContainer =>
      owner.ParentSelect is null
        ? null!
        : (ISelectionProvider)CreatePeerForElement(owner.ParentSelect);

    public void AddToSelection() => Select();

    public void RemoveFromSelection()
    {
      if (owner.ParentSelect?.IsMultiple == true && IsSelected)
      {
        owner.ParentSelect.SelectOption(owner);
      }
    }

    public void Select()
    {
      if (!owner.IsDisabled)
      {
        owner.ParentSelect?.SelectOption(owner);
      }
    }
  }
}

public class FsusOptionGroup : ContentControl
{
  private readonly TrackedOptionCollection options;
  internal int OptionsVersion { get; private set; }

  public string Label { get; set; } = string.Empty;
  public bool IsDisabled { get; set; }
  public Collection<FsusOption> Options => options;

  public FsusOptionGroup()
  {
    options = new TrackedOptionCollection(() => OptionsVersion++);
    FsusComponentClasses.SetBaseClasses(this, "fsus-option-group");
    SyncState();
  }

  private sealed class TrackedOptionCollection(Action onMutated) : Collection<FsusOption>
  {
    protected override void InsertItem(int index, FsusOption item) { base.InsertItem(index, item); onMutated(); }
    protected override void SetItem(int index, FsusOption item) { base.SetItem(index, item); onMutated(); }
    protected override void RemoveItem(int index) { base.RemoveItem(index); onMutated(); }
    protected override void ClearItems() { base.ClearItems(); onMutated(); }
  }

  internal void SyncState()
  {
    foreach (var option in Options)
    {
      option.GroupLabel = Label;
      if (IsDisabled)
      {
        option.IsDisabled = true;
      }
    }

    FsusComponentClasses.Ensure(this, "fsus-disabled", IsDisabled);
    AutomationProperties.SetName(this, Label);
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Group);
    AutomationProperties.SetItemStatus(this, $"{Options.Count.ToString(CultureInfo.InvariantCulture)} options");
  }
}

public class FsusSelect : ContentControl, IFsusOverlayLifecycle
{
  public static readonly StyledProperty<IEnumerable?> ItemsSourceProperty =
    AvaloniaProperty.Register<FsusSelect, IEnumerable?>(nameof(ItemsSource));

  public static readonly StyledProperty<object?> SelectedValueProperty =
    AvaloniaProperty.Register<FsusSelect, object?>(
      nameof(SelectedValue),
      defaultBindingMode: BindingMode.TwoWay);

  public static readonly StyledProperty<string?> DisplayMemberPathProperty =
    AvaloniaProperty.Register<FsusSelect, string?>(nameof(DisplayMemberPath));

  public static readonly StyledProperty<string?> SelectedValuePathProperty =
    AvaloniaProperty.Register<FsusSelect, string?>(nameof(SelectedValuePath));

  private readonly Dictionary<object, FsusOption> optionByValue = [];
  private FsusOption? nullValueOption;
  private readonly HashSet<object?> selectedValueSet = [];
  private readonly Dictionary<FsusOption, int> filteredIndexByOption = [];
  private readonly ReadOnlyCollection<FsusOption> filteredOptionsReadOnly;
  private readonly ReadOnlyCollection<FsusOption> virtualizedOptionsReadOnly;
  private readonly ReadOnlyCollection<object?> selectedValuesReadOnly;
  private readonly ReadOnlyCollection<string> selectedLabelsReadOnly;
  private FsusOption? lastSingleSelectedOption;
  protected readonly List<FsusOption> allOptions = [];
  protected readonly List<FsusOption> filteredOptions = [];
  protected readonly List<FsusOption> virtualizedOptions = [];
  protected readonly List<object?> selectedValues = [];
  protected readonly List<string> selectedLabels = [];
  protected FsusOverlayHost? overlayHost;
  private readonly bool hasProductionSelectSurface;
  private readonly TextBlock? selectedText;
  private readonly Popup? selectPopup;
  private readonly Border? popupBorder;
  private readonly ScrollViewer? popupScrollViewer;
  private readonly StackPanel? optionsPanel;
  private readonly TrackedCollection<FsusOption> options;
  private readonly TrackedCollection<FsusOptionGroup> optionGroups;
  private bool isUpdatingSelectedValue;
  private bool popupOptionsDirty;
  private bool itemsSourceDirty = true;
  private bool optionsDirty = true;
  private int lastOptionGroupsVersionSum;
  private string? cachedDisplayPath;
  private string[]? cachedDisplayPathSegments;
  private string? cachedValuePath;
  private string[]? cachedValuePathSegments;

  public FsusSelect() : this("fsus-select")
  {
  }

  protected FsusSelect(string baseClass)
  {
    options = new TrackedCollection<FsusOption>(() => optionsDirty = true);
    optionGroups = new TrackedCollection<FsusOptionGroup>(() => optionsDirty = true);
    filteredOptionsReadOnly = filteredOptions.AsReadOnly();
    virtualizedOptionsReadOnly = virtualizedOptions.AsReadOnly();
    selectedValuesReadOnly = selectedValues.AsReadOnly();
    selectedLabelsReadOnly = selectedLabels.AsReadOnly();
    FsusComponentClasses.SetBaseClasses(this, baseClass);
    if (baseClass != "fsus-select")
    {
      FsusComponentClasses.Ensure(this, "fsus-select", true);
    }

    Focusable = true;
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.ComboBox);
    hasProductionSelectSurface = baseClass == "fsus-select";
    if (hasProductionSelectSurface)
    {
      selectedText = new TextBlock
      {
        Name = "PART_SelectedText",
        VerticalAlignment = VerticalAlignment.Center,
        TextTrimming = TextTrimming.CharacterEllipsis,
      };
      selectedText.Classes.Add("fsus-select-selected-text");

      optionsPanel = new StackPanel { Name = "PART_OptionsPanel" };
      optionsPanel.Classes.Add("fsus-select-options");
      AutomationProperties.SetControlTypeOverride(optionsPanel, AutomationControlType.List);
      optionsPanel.AddHandler(
        InputElement.PointerPressedEvent,
        OnOptionsPanelPointerPressed,
        RoutingStrategies.Bubble);

      popupScrollViewer = new ScrollViewer
      {
        Content = optionsPanel,
        MaxHeight = 274,
        HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
        VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
      };

      popupBorder = new Border
      {
        Name = "PART_PopupBorder",
        Child = popupScrollViewer,
      };
      popupBorder.Classes.Add("fsus-select-popup-border");

      selectPopup = new Popup
      {
        Name = "PART_Popup",
        Child = popupBorder,
        PlacementTarget = this,
        Placement = PlacementMode.BottomEdgeAlignedLeft,
        PlacementConstraintAdjustment =
          PopupPositionerConstraintAdjustment.FlipY |
          PopupPositionerConstraintAdjustment.SlideX |
          PopupPositionerConstraintAdjustment.SlideY |
          PopupPositionerConstraintAdjustment.ResizeY,
        ShouldUseOverlayLayer = true,
        IsLightDismissEnabled = true,
        InheritsTransform = true,
      };
      selectPopup.Closed += OnSelectPopupClosed;

      var root = new Grid();
      root.Children.Add(selectedText);
      root.Children.Add(selectPopup);
      Content = root;
    }
    SyncState();
  }

  public event EventHandler<FsusPickerSelectionChangedEventArgs>? SelectionChanged;

  public Collection<FsusOption> Options => options;
  public Collection<FsusOptionGroup> OptionGroups => optionGroups;

  public IEnumerable? ItemsSource
  {
    get => GetValue(ItemsSourceProperty);
    set => SetValue(ItemsSourceProperty, value);
  }

  public object? SelectedValue
  {
    get => IsMultiple ? (selectedValues.Count > 0 ? selectedValues[0] : null) : GetValue(SelectedValueProperty);
    set => SetValue(SelectedValueProperty, value);
  }

  public string? DisplayMemberPath
  {
    get => GetValue(DisplayMemberPathProperty);
    set => SetValue(DisplayMemberPathProperty, value);
  }

  public string? SelectedValuePath
  {
    get => GetValue(SelectedValuePathProperty);
    set => SetValue(SelectedValuePathProperty, value);
  }

  public string? AccessibleName { get; set; }
  public bool IsMultiple { get; set; }
  public bool IsFilterable { get; set; }
  public bool IsClearable { get; set; }
  public string FilterText { get; protected set; } = string.Empty;
  public FsusComponentSize Size { get; set; } = FsusComponentSize.Md;
  public FsusAnchoredPlacement Placement { get; set; } = FsusAnchoredPlacement.BottomStart;
  public Rect AnchorBounds { get; set; } = new(0, 0, 240, 32);
  public Size OverlaySize { get; set; } = new(280, 240);
  public Rect ViewportBounds { get; set; } = new(0, 0, 1920, 1080);
  public int VirtualizationThreshold { get; set; } = 250;
  public int VisibleOptionLimit { get; set; } = 32;
  public int HighlightedIndex { get; protected set; } = -1;
  public bool IsOpen { get; protected set; }
  public FsusOverlayEntry? OverlayEntry { get; private set; }
  public int TotalOptionCount => allOptions.Count;
  public bool IsVirtualized { get; private set; }
  public int VirtualizedStartIndex { get; private set; }
  public int VirtualizedOptionCount => virtualizedOptions.Count;
  public int EstimatedRetainedOptionControls => IsVirtualized ? virtualizedOptions.Count + 4 : filteredOptions.Count;
  public IReadOnlyList<FsusOption> FilteredOptions => filteredOptionsReadOnly;
  public IReadOnlyList<FsusOption> VirtualizedOptions => virtualizedOptionsReadOnly;
  public IReadOnlyList<object?> SelectedValues => selectedValuesReadOnly;
  public IReadOnlyList<string> SelectedLabels => selectedLabelsReadOnly;
  public string SelectedLabel => selectedLabels.Count > 0 ? selectedLabels[0] : string.Empty;

  protected virtual bool SupportsVirtualization => false;
  protected virtual bool IsLoadingState => false;
  protected virtual bool IsRemoteState => false;
  protected virtual IEnumerable<FsusOption> GetAdditionalOptions()
  {
    if (ItemsSource is null)
    {
      yield break;
    }

    var displayPath = DisplayMemberPath;
    var valuePath = SelectedValuePath;
    var hasValuePath = !string.IsNullOrWhiteSpace(valuePath);
    var displaySegments = GetCachedPathSegments(displayPath, ref cachedDisplayPath, ref cachedDisplayPathSegments);
    var valueSegments = hasValuePath
      ? GetCachedPathSegments(valuePath, ref cachedValuePath, ref cachedValuePathSegments)
      : null;

    foreach (var item in ItemsSource)
    {
      if (item is FsusOption option)
      {
        yield return option;
        continue;
      }

      var labelValue = ResolveMemberPathSegments(item, displayPath, displaySegments);
      var value = !hasValuePath
        ? item
        : ResolveMemberPathSegments(item, valuePath, valueSegments);
      var label = labelValue?.ToString() ?? string.Empty;
      yield return new FsusOption
      {
        Value = value,
        Label = label,
        Content = label,
      };
    }
  }

  private static string[]? GetCachedPathSegments(
    string? path,
    ref string? cachedPath,
    ref string[]? cachedSegments)
  {
    if (string.IsNullOrWhiteSpace(path) || path.IndexOf('.') < 0)
    {
      return null;
    }
    if (!string.Equals(cachedPath, path, StringComparison.Ordinal) || cachedSegments is null)
    {
      cachedPath = path;
      cachedSegments = path.Split('.', StringSplitOptions.RemoveEmptyEntries);
    }
    return cachedSegments;
  }

  private static object? ResolveMemberPathSegments(object? item, string? path, string[]? segments)
  {
    if (item is null || string.IsNullOrWhiteSpace(path))
    {
      return item;
    }
    if (segments is null)
    {
      return ResolveMemberSegment(item, path);
    }
    object? current = item;
    for (var i = 0; i < segments.Length; i += 1)
    {
      if (current is null)
      {
        return null;
      }
      current = ResolveMemberSegment(current, segments[i]);
    }
    return current;
  }

  protected virtual bool HasAdditionalOptions() => ItemsSource is not null;

  public FsusOverlayEntry Open(FsusOverlayHost host)
  {
    ArgumentNullException.ThrowIfNull(host);
    RefreshOptions();
    return IsOpen && OverlayEntry is not null
      ? OverlayEntry
      : host.Open(this, CreateOverlayOptions());
  }

  public virtual ValueTask<bool> CloseAsync()
  {
    if (selectPopup?.IsOpen == true)
    {
      CloseProductionPopup();
      return ValueTask.FromResult(true);
    }

    if (OverlayEntry is null || overlayHost is null)
    {
      return ValueTask.FromResult(false);
    }

    return overlayHost.CloseAsync(OverlayEntry);
  }

  internal FsusOption? FindOptionByValue(object? value)
  {
    if (value is null)
    {
      return nullValueOption;
    }
    return optionByValue.TryGetValue(value, out var found) ? found : null;
  }

  internal bool IsValueSelected(object? value) => selectedValueSet.Contains(value);

  internal virtual void OnOptionsRefreshed() { }

  public void RefreshOptions()
  {
    OnOptionsRefreshed();
    itemsSourceDirty = false;
    optionsDirty = false;
    lastOptionGroupsVersionSum = ComputeOptionGroupsVersionSum();
    allOptions.Clear();
    optionByValue.Clear();
    nullValueOption = null;
    allOptions.AddRange(GetAdditionalOptions());
    foreach (var group in OptionGroups)
    {
      group.SyncState();
      allOptions.AddRange(group.Options);
    }

    for (var i = 0; i < Options.Count; i += 1)
    {
      var option = Options[i];
      option.GroupLabel = null;
      allOptions.Add(option);
    }

    for (var i = 0; i < allOptions.Count; i += 1)
    {
      var option = allOptions[i];
      option.ParentSelect = this;
      if (option.Value is null)
      {
        nullValueOption ??= option;
      }
      else
      {
        optionByValue.TryAdd(option.Value, option);
      }
    }

    RebuildFilteredOptions();
    if (hasProductionSelectSurface)
    {
      SyncSelectionFromBindableValue(SelectedValue, emitChange: false, skipOptionSync: true);
    }
    SyncSelectionLabels();
    SyncOptionStates();
    if (selectPopup?.IsOpen == true)
    {
      RebuildProductionPopupOptions();
    }
    else
    {
      popupOptionsDirty = true;
    }
    SyncState();
  }

  public virtual void ApplyFilter(string query)
  {
    FilterText = query ?? string.Empty;
    RebuildFilteredOptions();
    SyncOptionStates();
    SyncState();
  }

  public virtual bool SelectValue(object? value)
  {
    RefreshOptionsIfNeeded();
    var option = FindOptionByValue(value);
    return option is not null && SelectOption(option);
  }

  public virtual bool SelectOption(FsusOption option)
  {
    ArgumentNullException.ThrowIfNull(option);
    if (option.IsDisabled)
    {
      return false;
    }

    var hasSelectionListener = SelectionChanged is not null;
    var oldValue = hasSelectionListener ? selectedValues.ToArray() : null;
    FsusOption? deselectedOption = null;
    if (IsMultiple)
    {
      if (!selectedValueSet.Add(option.Value))
      {
        selectedValueSet.Remove(option.Value);
        for (var i = selectedValues.Count - 1; i >= 0; i -= 1)
        {
          if (ValuesEqual(selectedValues[i], option.Value))
          {
            selectedValues.RemoveAt(i);
            if (i < selectedLabels.Count)
            {
              selectedLabels.RemoveAt(i);
            }
          }
        }
      }
      else
      {
        selectedValues.Add(option.Value);
        selectedLabels.Add(option.Label ?? option.Value?.ToString() ?? string.Empty);
      }
    }
    else
    {
      deselectedOption = lastSingleSelectedOption ??
        (selectedValues.Count > 0 ? FindOptionByValue(selectedValues[0]) : null);
      selectedValues.Clear();
      selectedValueSet.Clear();
      selectedLabels.Clear();
      selectedValues.Add(option.Value);
      selectedValueSet.Add(option.Value);
      selectedLabels.Add(option.Label ?? option.Value?.ToString() ?? string.Empty);
      lastSingleSelectedOption = option;
    }

    // O(1) incremental sync of only the affected option(s) instead of all N options.
    if (deselectedOption is not null && !ReferenceEquals(deselectedOption, option))
    {
      var prevIdx = filteredIndexByOption.TryGetValue(deselectedOption, out var pi) ? pi : -1;
      deselectedOption.SyncState(selectedValueSet.Contains(deselectedOption.Value), prevIdx == HighlightedIndex);
    }
    var optIdx = filteredIndexByOption.TryGetValue(option, out var oi) ? oi : -1;
    option.SyncState(selectedValueSet.Contains(option.Value), optIdx == HighlightedIndex);

    if (!IsMultiple)
    {
      isUpdatingSelectedValue = true;
      SetCurrentValue(SelectedValueProperty, option.Value);
      isUpdatingSelectedValue = false;
    }
    if (hasProductionSelectSurface && OverlayEntry is null && selectPopup?.IsOpen == true)
    {
      CloseProductionPopup();
    }
    SyncState();
    if (oldValue is not null)
    {
      EmitSelectionIfChanged(oldValue);
    }
    return true;
  }

  public virtual void ClearSelection()
  {
    if (!IsClearable || selectedValues.Count == 0)
    {
      return;
    }

    var hasSelectionListener = SelectionChanged is not null;
    var oldValue = hasSelectionListener ? selectedValues.ToArray() : null;
    selectedValues.Clear();
    selectedValueSet.Clear();
    selectedLabels.Clear();
    lastSingleSelectedOption = null;
    isUpdatingSelectedValue = true;
    SetCurrentValue(SelectedValueProperty, null);
    isUpdatingSelectedValue = false;
    FilterText = string.Empty;
    RebuildFilteredOptions();
    SyncOptionStates();
    SyncState();
    EmitSelectionIfChanged(oldValue);
  }

  public virtual void ScrollToOption(int startIndex)
  {
    RefreshOptionsIfNeeded();
    var maxStart = Math.Max(0, filteredOptions.Count - Math.Max(1, VisibleOptionLimit));
    VirtualizedStartIndex = Math.Clamp(startIndex, 0, maxStart);
    RebuildVirtualizedOptions();
    SyncVirtualizedOptionStates();
    SyncState();
  }

  public virtual void OnOverlayOpened(FsusOverlayEntry entry)
  {
    OverlayEntry = entry;
    overlayHost = entry.Content.Parent as FsusOverlayHost;
    IsOpen = true;
    SyncState();
  }

  public virtual void OnOverlayClosed(FsusOverlayCloseReason reason)
  {
    OverlayEntry = null;
    overlayHost = null;
    IsOpen = false;
    SyncState();
  }

  protected virtual ValueTask<bool> HandleKeyAsync(Key key)
  {
    if (hasProductionSelectSurface && OverlayEntry is null)
    {
      return ValueTask.FromResult(ProcessProductionKey(key));
    }

    RefreshOptionsIfNeeded();
    return key switch
    {
      Key.Down => ValueTask.FromResult(MoveHighlight(1)),
      Key.Up => ValueTask.FromResult(MoveHighlight(-1)),
      Key.Enter => ValueTask.FromResult(SelectHighlightedOption()),
      Key.Escape => CloseAsync(),
      _ => ValueTask.FromResult(false),
    };
  }

  protected virtual string ResolveAutomationName() =>
    FsusComponentClasses.ResolveName(AccessibleName, SelectedLabel);

  internal virtual bool HandlesOwnAutomationItemStatus => false;

  private string? lastSelectAutomationName;
  private string? lastSelectItemStatus;

  protected virtual void SyncState()
  {
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-open", IsOpen);
    FsusComponentClasses.Ensure(this, "fsus-multiple", IsMultiple);
    FsusComponentClasses.Ensure(this, "fsus-single", !IsMultiple);
    FsusComponentClasses.Ensure(this, "fsus-filterable", IsFilterable);
    FsusComponentClasses.Ensure(this, "fsus-clearable", IsClearable);
    FsusComponentClasses.Ensure(this, "fsus-filtered", !string.IsNullOrWhiteSpace(FilterText));
    FsusComponentClasses.Ensure(this, "fsus-empty", selectedValues.Count == 0);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
    FsusComponentClasses.Ensure(this, "fsus-virtualized", IsVirtualized);
    FsusComponentClasses.Ensure(this, "fsus-loading", IsLoadingState);
    FsusComponentClasses.Ensure(this, "fsus-remote", IsRemoteState);
    var name = ResolveAutomationName();
    if (!string.Equals(lastSelectAutomationName, name, StringComparison.Ordinal))
    {
      lastSelectAutomationName = name;
      AutomationProperties.SetName(this, name);
    }
    if (!HandlesOwnAutomationItemStatus)
    {
      var itemStatus = FormatSelectItemStatus(IsOpen, IsMultiple, selectedValues.Count);
      if (!string.Equals(lastSelectItemStatus, itemStatus, StringComparison.Ordinal))
      {
        lastSelectItemStatus = itemStatus;
        AutomationProperties.SetItemStatus(this, itemStatus);
      }
    }
    if (selectedText is not null)
    {
      selectedText.Text = SelectedLabel;
    }
  }

  private static string FormatSelectItemStatus(bool isOpen, bool isMultiple, int selectedCount)
  {
    if (selectedCount == 0)
    {
      return isOpen
        ? (isMultiple ? "open multiple 0 selected" : "open single 0 selected")
        : (isMultiple ? "closed multiple 0 selected" : "closed single 0 selected");
    }
    if (selectedCount == 1)
    {
      return isOpen
        ? (isMultiple ? "open multiple 1 selected" : "open single 1 selected")
        : (isMultiple ? "closed multiple 1 selected" : "closed single 1 selected");
    }
    return $"{(isOpen ? "open" : "closed")} {(isMultiple ? "multiple" : "single")} {selectedCount.ToString(CultureInfo.InvariantCulture)} selected";
  }

  protected override AutomationPeer OnCreateAutomationPeer() =>
    new FsusSelectAutomationPeer(this);

  protected override void OnPointerPressed(PointerPressedEventArgs e)
  {
    base.OnPointerPressed(e);
    if (!hasProductionSelectSurface || !IsEnabled)
    {
      return;
    }

    if (selectPopup?.IsOpen == true)
    {
      CloseProductionPopup();
    }
    else
    {
      OpenProductionPopup();
    }
    e.Handled = true;
  }

  protected override void OnKeyDown(KeyEventArgs e)
  {
    if (hasProductionSelectSurface && ProcessProductionKey(e.Key))
    {
      e.Handled = true;
      return;
    }

    base.OnKeyDown(e);
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (change.Property == ItemsSourceProperty)
    {
      if (change.OldValue is INotifyCollectionChanged oldCollection)
      {
        oldCollection.CollectionChanged -= OnItemsSourceCollectionChanged;
      }
      if (change.NewValue is INotifyCollectionChanged newCollection)
      {
        newCollection.CollectionChanged += OnItemsSourceCollectionChanged;
      }
      itemsSourceDirty = true;
      RefreshOptions();
    }
    else if (change.Property == SelectedValueProperty && !isUpdatingSelectedValue)
    {
      SyncSelectionFromBindableValue(SelectedValue, emitChange: true);
    }
    else if (
      change.Property == DisplayMemberPathProperty ||
      change.Property == SelectedValuePathProperty)
    {
      itemsSourceDirty = true;
      RefreshOptions();
    }
    else if (change.Property == IsEnabledProperty)
    {
      if (!IsEnabled)
      {
        CloseProductionPopup();
      }
      SyncState();
    }
  }

  protected void RefreshOptionsIfNeeded()
  {
    if (allOptions.Count == 0 && (Options.Count > 0 || OptionGroups.Count > 0 || HasAdditionalOptions()))
    {
      RefreshOptions();
    }
  }

  protected void RebuildFilteredOptions()
  {
    filteredOptions.Clear();
    filteredIndexByOption.Clear();
    var query = FilterText.Trim();
    if (query.Length == 0)
    {
      for (var i = 0; i < allOptions.Count; i += 1)
      {
        var option = allOptions[i];
        filteredIndexByOption[option] = i;
        filteredOptions.Add(option);
      }
    }
    else
    {
      for (var i = 0; i < allOptions.Count; i += 1)
      {
        var option = allOptions[i];
        if (option.Label.Contains(query, StringComparison.OrdinalIgnoreCase))
        {
          filteredIndexByOption[option] = filteredOptions.Count;
          filteredOptions.Add(option);
          continue;
        }
        var valStr = option.Value is string s ? s : option.Value?.ToString();
        if (valStr is not null && valStr.Contains(query, StringComparison.OrdinalIgnoreCase))
        {
          filteredIndexByOption[option] = filteredOptions.Count;
          filteredOptions.Add(option);
        }
      }
    }

    HighlightedIndex = FindFirstEnabledIndex(filteredOptions);
    IsVirtualized = SupportsVirtualization && filteredOptions.Count > VirtualizationThreshold;
    VirtualizedStartIndex = 0;
    RebuildVirtualizedOptions();
  }

  protected void RebuildVirtualizedOptions()
  {
    virtualizedOptions.Clear();
    if (!IsVirtualized)
    {
      virtualizedOptions.AddRange(filteredOptions);
      return;
    }

    var limit = Math.Max(1, VisibleOptionLimit);
    var end = Math.Min(filteredOptions.Count, VirtualizedStartIndex + limit);
    for (var i = VirtualizedStartIndex; i < end; i += 1)
    {
      virtualizedOptions.Add(filteredOptions[i]);
    }
  }

  private void SyncVirtualizedOptionStates()
  {
    if (!IsVirtualized)
    {
      SyncOptionStates();
      return;
    }

    var start = VirtualizedStartIndex;
    for (var index = 0; index < virtualizedOptions.Count; index++)
    {
      var option = virtualizedOptions[index];
      option.SyncState(
        selectedValueSet.Contains(option.Value),
        start + index == HighlightedIndex);
    }
  }

  protected void SyncOptionStates()
  {
    if (IsVirtualized)
    {
      SyncVirtualizedOptionStates();
      return;
    }
    for (var index = 0; index < filteredOptions.Count; index++)
    {
      var option = filteredOptions[index];
      option.SyncState(
        selectedValueSet.Contains(option.Value),
        index == HighlightedIndex);
    }
  }

  protected void SyncSelectionLabels()
  {
    selectedLabels.Clear();
    for (var i = 0; i < selectedValues.Count; i += 1)
    {
      var selectedValue = selectedValues[i];
      var option = FindOptionByValue(selectedValue);
      selectedLabels.Add(option?.Label ?? selectedValue?.ToString() ?? string.Empty);
    }
  }

  private bool SelectHighlightedOption() =>
    HighlightedIndex >= 0 &&
    HighlightedIndex < filteredOptions.Count &&
    SelectOption(filteredOptions[HighlightedIndex]);

  protected bool MoveHighlight(int delta)
  {
    if (filteredOptions.Count == 0)
    {
      return false;
    }

    var previous = HighlightedIndex;
    var current = previous < 0 ? -1 : previous;
    for (var step = 0; step < filteredOptions.Count; step++)
    {
      current = (current + delta + filteredOptions.Count) % filteredOptions.Count;
      if (!filteredOptions[current].IsDisabled)
      {
        HighlightedIndex = current;
        if (previous >= 0 && previous < filteredOptions.Count && previous != current)
        {
          var prevOpt = filteredOptions[previous];
          prevOpt.SyncState(selectedValueSet.Contains(prevOpt.Value), false);
        }
        var curOpt = filteredOptions[current];
        curOpt.SyncState(selectedValueSet.Contains(curOpt.Value), true);
        SyncState();
        return true;
      }
    }

    return false;
  }

  private void OnItemsSourceCollectionChanged(object? sender, NotifyCollectionChangedEventArgs e)
  {
    itemsSourceDirty = true;
    RefreshOptions();
  }

  private int ComputeOptionGroupsVersionSum()
  {
    var sum = 0;
    for (var i = 0; i < optionGroups.Count; i += 1)
    {
      sum = unchecked(sum * 31 + optionGroups[i].OptionsVersion);
    }
    return sum;
  }

  private void OpenProductionPopup()
  {
    if (!hasProductionSelectSurface || !IsEnabled || selectPopup is null || popupBorder is null)
    {
      return;
    }

    if (itemsSourceDirty || optionsDirty ||
      (optionGroups.Count > 0 && ComputeOptionGroupsVersionSum() != lastOptionGroupsVersionSum) ||
      allOptions.Count == 0)
    {
      RefreshOptions();
    }
    if (popupOptionsDirty)
    {
      RebuildProductionPopupOptions();
    }
    if (filteredOptions.Count == 0)
    {
      return;
    }

    var selectedIndex = -1;
    for (var i = 0; i < filteredOptions.Count; i += 1)
    {
      var opt = filteredOptions[i];
      if (!opt.IsDisabled && selectedValueSet.Contains(opt.Value))
      {
        selectedIndex = i;
        break;
      }
    }
    var prevHighlight = HighlightedIndex;
    HighlightedIndex = selectedIndex >= 0 ? selectedIndex : FindFirstEnabledIndex(filteredOptions);
    if (prevHighlight != HighlightedIndex)
    {
      if (prevHighlight >= 0 && prevHighlight < filteredOptions.Count)
      {
        var prevOpt = filteredOptions[prevHighlight];
        prevOpt.SyncState(selectedValueSet.Contains(prevOpt.Value), false);
      }
      if (HighlightedIndex >= 0 && HighlightedIndex < filteredOptions.Count)
      {
        var curOpt = filteredOptions[HighlightedIndex];
        curOpt.SyncState(selectedValueSet.Contains(curOpt.Value), true);
      }
    }
    popupBorder.MinWidth = Math.Max(Bounds.Width, 1);
    selectPopup.Placement = ResolveViewportPlacement();
    selectPopup.IsOpen = true;
    IsOpen = true;
    SyncState();
  }

  private void CloseProductionPopup()
  {
    if (selectPopup is not null)
    {
      selectPopup.IsOpen = false;
    }
    IsOpen = false;
    SyncState();
    if (IsEnabled)
    {
      Focus();
    }
  }

  private bool ProcessProductionKey(Key key)
  {
    if (!IsEnabled)
    {
      return false;
    }

    switch (key)
    {
      case Key.Down:
      case Key.Up:
        if (selectPopup?.IsOpen != true)
        {
          OpenProductionPopup();
          return IsOpen;
        }
        return MoveHighlight(key == Key.Down ? 1 : -1);

      case Key.Enter:
        if (selectPopup?.IsOpen != true)
        {
          OpenProductionPopup();
          return IsOpen;
        }
        var selected = SelectHighlightedOption();
        if (selected)
        {
          CloseProductionPopup();
        }
        return selected;

      case Key.Escape:
        if (selectPopup?.IsOpen == true)
        {
          CloseProductionPopup();
          return true;
        }
        return false;

      default:
        return false;
    }
  }

  private void RebuildProductionPopupOptions()
  {
    popupOptionsDirty = false;
    if (optionsPanel is null)
    {
      return;
    }

    optionsPanel.Children.Clear();
    var options = IsVirtualized ? virtualizedOptions : filteredOptions;
    if (options.Count == 0)
    {
      return;
    }
    for (var i = 0; i < options.Count; i += 1)
    {
      if (options[i].Parent is Panel parent)
      {
        parent.Children.Remove(options[i]);
      }
    }
    optionsPanel.Children.AddRange(options);
  }

  private void OnOptionsPanelPointerPressed(object? sender, PointerPressedEventArgs e)
  {
    var option = (e.Source as Visual)?.FindAncestorOfType<FsusOption>(includeSelf: true);
    if (option is not null && !option.IsDisabled && SelectOption(option))
    {
      e.Handled = true;
    }
  }

  private void OnSelectPopupClosed(object? sender, EventArgs e)
  {
    IsOpen = false;
    SyncState();
  }

  private void SyncSelectionFromBindableValue(object? value, bool emitChange, bool skipOptionSync = false)
  {
    var hasSelectionListener = SelectionChanged is not null;
    var oldValue = hasSelectionListener ? selectedValues.ToArray() : null;
    selectedValues.Clear();
    selectedValueSet.Clear();
    selectedLabels.Clear();
    lastSingleSelectedOption = null;
    if (value is not null)
    {
      var option = FindOptionByValue(value);
      if (option is not null && !option.IsDisabled)
      {
        selectedValues.Add(option.Value);
        selectedValueSet.Add(option.Value);
        lastSingleSelectedOption = option;
      }
    }

    if (!skipOptionSync)
    {
      SyncSelectionLabels();
      SyncOptionStates();
      SyncState();
    }
    if (emitChange)
    {
      EmitSelectionIfChanged(oldValue);
    }
  }

  private static readonly ConcurrentDictionary<(Type Type, string Segment), PropertyInfo?> MemberPropertyCache = new();

  [UnconditionalSuppressMessage(
    "Trimming",
    "IL2070",
    Justification = "DisplayMemberPath and SelectedValuePath are explicit runtime member-path contracts; dictionary-backed items remain reflection-free.")]
  private static PropertyInfo? LookupPublicProperty(Type type, string segment)
  {
    var prop = type.GetProperty(segment, BindingFlags.Instance | BindingFlags.Public);
    return prop is not null && prop.GetIndexParameters().Length == 0 ? prop : null;
  }

  private static PropertyInfo? ResolveCachedProperty(Type type, string segment) =>
    MemberPropertyCache.GetOrAdd(
      (type, segment),
      static key => LookupPublicProperty(key.Type, key.Segment));

  private static object? ResolveMemberSegment(object current, string segment)
  {
    if (current is IReadOnlyDictionary<string, object?> readOnlyDictionary &&
        readOnlyDictionary.TryGetValue(segment, out var readOnlyValue))
    {
      return readOnlyValue;
    }
    if (current is IDictionary dictionary && dictionary.Contains(segment))
    {
      return dictionary[segment];
    }

    var property = ResolveCachedProperty(current.GetType(), segment);
    return property?.GetValue(current);
  }

  private static PlacementMode ToPopupPlacement(FsusAnchoredPlacement placement) =>
    placement switch
    {
      FsusAnchoredPlacement.BottomEnd => PlacementMode.BottomEdgeAlignedRight,
      FsusAnchoredPlacement.TopStart => PlacementMode.TopEdgeAlignedLeft,
      FsusAnchoredPlacement.TopEnd => PlacementMode.TopEdgeAlignedRight,
      FsusAnchoredPlacement.LeftStart => PlacementMode.LeftEdgeAlignedTop,
      FsusAnchoredPlacement.LeftEnd => PlacementMode.LeftEdgeAlignedBottom,
      FsusAnchoredPlacement.RightStart => PlacementMode.RightEdgeAlignedTop,
      FsusAnchoredPlacement.RightEnd => PlacementMode.RightEdgeAlignedBottom,
      _ => PlacementMode.BottomEdgeAlignedLeft,
    };

  private PlacementMode ResolveViewportPlacement()
  {
    var requested = ToPopupPlacement(Placement);
    if (
      popupBorder is null ||
      popupScrollViewer is null ||
      TopLevel.GetTopLevel(this) is not TopLevel topLevel ||
      this.TranslatePoint(new Point(0, 0), topLevel) is not Point anchor)
    {
      return requested;
    }

    popupScrollViewer.MaxHeight = 274;
    popupBorder.Measure(new Size(Math.Max(Bounds.Width, 1), double.PositiveInfinity));
    var desiredHeight = Math.Min(274, popupBorder.DesiredSize.Height);
    var topAvailable = Math.Max(0, anchor.Y - 8);
    var bottomAvailable = Math.Max(
      0,
      topLevel.ClientSize.Height - anchor.Y - Bounds.Height - 8);
    var isBottom = requested is
      PlacementMode.Bottom or
      PlacementMode.BottomEdgeAlignedLeft or
      PlacementMode.BottomEdgeAlignedRight;
    var isTop = requested is
      PlacementMode.Top or
      PlacementMode.TopEdgeAlignedLeft or
      PlacementMode.TopEdgeAlignedRight;

    var resolved = requested;
    var available = isTop ? topAvailable : bottomAvailable;
    if (isBottom && bottomAvailable < desiredHeight && topAvailable > bottomAvailable)
    {
      resolved = requested == PlacementMode.BottomEdgeAlignedRight
        ? PlacementMode.TopEdgeAlignedRight
        : PlacementMode.TopEdgeAlignedLeft;
      available = topAvailable;
    }
    else if (isTop && topAvailable < desiredHeight && bottomAvailable > topAvailable)
    {
      resolved = requested == PlacementMode.TopEdgeAlignedRight
        ? PlacementMode.BottomEdgeAlignedRight
        : PlacementMode.BottomEdgeAlignedLeft;
      available = bottomAvailable;
    }

    if (isBottom || isTop)
    {
      popupScrollViewer.MaxHeight = Math.Max(1, Math.Min(274, available - 16));
    }
    return resolved;
  }

  private sealed class FsusSelectAutomationPeer(FsusSelect owner)
    : ControlAutomationPeer(owner), IExpandCollapseProvider, ISelectionProvider
  {
    public ExpandCollapseState ExpandCollapseState => owner.IsOpen
      ? ExpandCollapseState.Expanded
      : ExpandCollapseState.Collapsed;

    public bool ShowsMenu => true;

    public bool CanSelectMultiple => owner.IsMultiple;

    public bool IsSelectionRequired => false;

    public void Expand() => owner.OpenProductionPopup();

    public void Collapse() => owner.CloseProductionPopup();

    public IReadOnlyList<AutomationPeer> GetSelection()
    {
      if (owner.selectedValues.Count == 0)
      {
        return Array.Empty<AutomationPeer>();
      }
      if (owner.selectedValues.Count == 1)
      {
        var single = owner.FindOptionByValue(owner.selectedValues[0]);
        return single is not null
          ? [CreatePeerForElement(single)]
          : Array.Empty<AutomationPeer>();
      }
      var peers = new List<AutomationPeer>(owner.selectedValues.Count);
      for (var i = 0; i < owner.allOptions.Count; i += 1)
      {
        var option = owner.allOptions[i];
        if (owner.selectedValueSet.Contains(option.Value))
        {
          peers.Add(CreatePeerForElement(option));
        }
      }
      return peers;
    }
  }

  private void EmitSelectionIfChanged(IReadOnlyList<object?>? oldValue)
  {
    if (oldValue is null || SelectionChanged is null)
    {
      return;
    }
    if (oldValue.Count == selectedValues.Count)
    {
      var same = true;
      for (var i = 0; i < oldValue.Count; i += 1)
      {
        if (!ValuesEqual(oldValue[i], selectedValues[i]))
        {
          same = false;
          break;
        }
      }
      if (same)
      {
        return;
      }
    }

    SelectionChanged.Invoke(
      this,
      new FsusPickerSelectionChangedEventArgs(oldValue, selectedValues.ToArray()));
  }

  private sealed class TrackedCollection<T>(Action onMutated) : Collection<T>
  {
    protected override void InsertItem(int index, T item) { base.InsertItem(index, item); onMutated(); }
    protected override void SetItem(int index, T item) { base.SetItem(index, item); onMutated(); }
    protected override void RemoveItem(int index) { base.RemoveItem(index); onMutated(); }
    protected override void ClearItems() { base.ClearItems(); onMutated(); }
  }

  private FsusOverlayOptions CreateOverlayOptions() =>
    new()
    {
      IsModal = false,
      CloseOnEscape = true,
      CloseOnPointerOutside = true,
      AnchorBounds = AnchorBounds,
      OverlaySize = OverlaySize,
      ViewportBounds = ViewportBounds,
      Placement = ToOverlayPlacement(Placement),
    };

  private static int FindFirstEnabledIndex(IReadOnlyList<FsusOption> options)
  {
    for (var index = 0; index < options.Count; index++)
    {
      if (!options[index].IsDisabled)
      {
        return index;
      }
    }

    return -1;
  }

  protected internal static bool ValuesEqual(object? first, object? second) =>
    EqualityComparer<object?>.Default.Equals(first, second);

  private static FsusOverlayPlacement ToOverlayPlacement(FsusAnchoredPlacement placement) =>
    placement switch
    {
      FsusAnchoredPlacement.BottomEnd => FsusOverlayPlacement.BottomEnd,
      FsusAnchoredPlacement.TopStart => FsusOverlayPlacement.TopStart,
      FsusAnchoredPlacement.TopEnd => FsusOverlayPlacement.TopEnd,
      FsusAnchoredPlacement.LeftStart => FsusOverlayPlacement.LeftStart,
      FsusAnchoredPlacement.LeftEnd => FsusOverlayPlacement.LeftEnd,
      FsusAnchoredPlacement.RightStart => FsusOverlayPlacement.RightStart,
      FsusAnchoredPlacement.RightEnd => FsusOverlayPlacement.RightEnd,
      _ => FsusOverlayPlacement.BottomStart,
    };
}

public class FsusSelectV2 : FsusSelect
{
  public FsusSelectV2() : base("fsus-select-v2")
  {
  }

  protected override bool SupportsVirtualization => true;
}

