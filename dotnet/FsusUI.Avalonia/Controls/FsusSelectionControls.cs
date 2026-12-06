using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Input;

namespace FsusUI.Avalonia.Controls;

public sealed class FsusCheckboxValueChangedEventArgs(
  bool? oldValue,
  bool? newValue,
  object? itemValue) : EventArgs
{
  public bool? OldValue { get; } = oldValue;

  public bool? NewValue { get; } = newValue;

  public object? ItemValue { get; } = itemValue;
}

public sealed class FsusSwitchValueChangedEventArgs(
  bool oldValue,
  bool newValue) : EventArgs
{
  public bool OldValue { get; } = oldValue;

  public bool NewValue { get; } = newValue;
}

public sealed class FsusSelectionChangedEventArgs(
  IReadOnlyList<object?> oldValue,
  IReadOnlyList<object?> newValue) : EventArgs
{
  public IReadOnlyList<object?> OldValue { get; } = oldValue;

  public IReadOnlyList<object?> NewValue { get; } = newValue;
}

public sealed class FsusRadioSelectionChangedEventArgs(
  object? oldValue,
  object? newValue) : EventArgs
{
  public object? OldValue { get; } = oldValue;

  public object? NewValue { get; } = newValue;
}

public class FsusCheckbox : CheckBox
{
  public static readonly StyledProperty<object?> ItemValueProperty =
    AvaloniaProperty.Register<FsusCheckbox, object?>(nameof(ItemValue));

  public static readonly StyledProperty<FsusComponentSize> SizeProperty =
    AvaloniaProperty.Register<FsusCheckbox, FsusComponentSize>(
      nameof(Size),
      FsusComponentSize.Md);

  public static readonly StyledProperty<bool> IsLoadingProperty =
    AvaloniaProperty.Register<FsusCheckbox, bool>(nameof(IsLoading));

  public static readonly StyledProperty<string?> AccessibleNameProperty =
    AvaloniaProperty.Register<FsusCheckbox, string?>(nameof(AccessibleName));

  private bool? enabledBeforeLoading;
  private bool suppressGroupCallback;
  internal bool? CachedIsChecked = false;
  internal object? CachedItemValue;
  internal bool CachedIsEnabled = true;
  internal bool CachedIsLoading;

  internal FsusCheckboxGroup? OwnerGroup { get; set; }

  public FsusCheckbox()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-checkbox");
    AutomationProperties.SetAccessibilityView(this, AccessibilityView.Control);
    AutomationProperties.SetControlTypeOverride(
      this,
      AutomationControlType.CheckBox);
    SyncClasses();
    SyncAutomation();
  }

  public event EventHandler<FsusCheckboxValueChangedEventArgs>? ValueChanged;

  public object? ItemValue
  {
    get => GetValue(ItemValueProperty);
    set => SetValue(ItemValueProperty, value);
  }

  public FsusComponentSize Size
  {
    get => GetValue(SizeProperty);
    set => SetValue(SizeProperty, value);
  }

  public bool IsLoading
  {
    get => GetValue(IsLoadingProperty);
    set => SetValue(IsLoadingProperty, value);
  }

  public string? AccessibleName
  {
    get => GetValue(AccessibleNameProperty);
    set => SetValue(AccessibleNameProperty, value);
  }

  public bool IsIndeterminate
  {
    get => IsChecked is null;
    set
    {
      if (value)
      {
        IsThreeState = true;
        IsChecked = null;
        return;
      }

      if (IsChecked is null)
      {
        IsChecked = false;
      }
    }
  }

  public void ToggleValue()
  {
    if (!CanToggle())
    {
      return;
    }

    IsChecked = IsChecked switch
    {
      true => false,
      false => true,
      _ => true,
    };
  }

  protected bool HandleKey(Key key)
  {
    if (key != Key.Space)
    {
      return false;
    }

    ToggleValue();
    return true;
  }

  internal void SetCheckedFromGroup(bool? isChecked)
  {
    suppressGroupCallback = true;
    IsChecked = isChecked;
    suppressGroupCallback = false;
  }

  protected override void OnClick()
  {
    if (!CanToggle())
    {
      return;
    }

    base.OnClick();
  }

  protected override void OnKeyDown(KeyEventArgs e)
  {
    if (HandleKey(e.Key))
    {
      e.Handled = true;
      return;
    }

    base.OnKeyDown(e);
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (change.Property == ItemValueProperty)
    {
      CachedItemValue = change.NewValue;
    }
    else if (change.Property == IsEnabledProperty)
    {
      CachedIsEnabled = change.NewValue is bool b && b;
    }
    else if (change.Property == IsLoadingProperty)
    {
      CachedIsLoading = change.NewValue is bool b && b;
    }

    if (
      change.Property == SizeProperty ||
      change.Property == IsLoadingProperty ||
      change.Property == IsEnabledProperty ||
      change.Property == IsCheckedProperty ||
      change.Property == IsThreeStateProperty ||
      change.Property == IsKeyboardFocusWithinProperty)
    {
      if (change.Property == IsCheckedProperty)
      {
        CachedIsChecked = ToNullableBool(change.NewValue);
      }
      SyncClasses();
    }

    if (
      change.Property == AccessibleNameProperty ||
      change.Property == IsLoadingProperty)
    {
      SyncAutomation();
    }

    if (change.Property == IsCheckedProperty)
    {
      SyncAutomation();
      if (ValueChanged is not null)
      {
        var oldValue = ToNullableBool(change.OldValue);
        var newValue = CachedIsChecked;
        ValueChanged.Invoke(
          this,
          new FsusCheckboxValueChangedEventArgs(oldValue, newValue, CachedItemValue));
      }

      if (!suppressGroupCallback)
      {
        OwnerGroup?.UpdateSelectionFromChild(this);
      }
    }
  }

  private bool CanToggle() => IsEnabled && !IsLoading;

  private void SyncClasses()
  {
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-checked", IsChecked == true);
    FsusComponentClasses.Ensure(this, "fsus-unchecked", IsChecked == false);
    FsusComponentClasses.Ensure(this, "fsus-indeterminate", IsChecked is null);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
    FsusComponentClasses.Ensure(this, "fsus-loading", IsLoading);
    FsusComponentClasses.Ensure(this, "fsus-focus-visible", IsKeyboardFocusWithin);

    FsusControlAvailability.SyncDisabled(this, IsLoading, ref enabledBeforeLoading);
  }

  private void SyncAutomation()
  {
    if (!string.IsNullOrWhiteSpace(AccessibleName))
    {
      AutomationProperties.SetName(this, AccessibleName!);
    }

    AutomationProperties.SetItemStatus(this, ResolveCheckedStatus(CachedIsChecked));
  }

  private static string ResolveCheckedStatus(bool? value) =>
    value switch
    {
      true => "checked",
      false => "unchecked",
      _ => "indeterminate",
    };

  private static bool? ToNullableBool(object? value) =>
    value is bool boolValue ? boolValue : null;
}

public class FsusCheckboxGroup : StackPanel
{
  public static readonly StyledProperty<IReadOnlyList<object?>> SelectedValuesProperty =
    AvaloniaProperty.Register<FsusCheckboxGroup, IReadOnlyList<object?>>(
      nameof(SelectedValues),
      Array.Empty<object?>());

  public static readonly StyledProperty<FsusComponentSize> SizeProperty =
    AvaloniaProperty.Register<FsusCheckboxGroup, FsusComponentSize>(
      nameof(Size),
      FsusComponentSize.Md);

  private bool isSyncingChildren;
  private bool skipNextSelectedValuesSync;
  private bool sizeOfSetSyncQueued;
  private bool sizeOfSetDirty;
  private readonly Dictionary<FsusCheckbox, bool> enabledBeforeGroupDisabled = [];
  private readonly List<FsusCheckbox> cachedCheckboxes = [];
  private readonly HashSet<object?> selectedValueSet = [];

  public FsusCheckboxGroup()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-checkbox-group");
    Spacing = 6;
    Children.CollectionChanged += OnChildrenCollectionChanged;
    SyncClasses();
  }

  public event EventHandler<FsusSelectionChangedEventArgs>? SelectionChanged;

  public IReadOnlyList<object?> SelectedValues
  {
    get => GetValue(SelectedValuesProperty);
    set => SetValue(SelectedValuesProperty, NormalizeSelectedValues(value));
  }

  public FsusComponentSize Size
  {
    get => GetValue(SizeProperty);
    set => SetValue(SizeProperty, value);
  }

  public void SetSelectedValues(IEnumerable<object?> values)
  {
    SelectedValues = NormalizeSelectedValues(values);
  }

  public void RefreshGroupState()
  {
    SyncClasses();
    SyncChildrenFromValues();
  }

  private void OnChildrenCollectionChanged(
    object? sender,
    System.Collections.Specialized.NotifyCollectionChangedEventArgs e)
  {
    if (e.Action == System.Collections.Specialized.NotifyCollectionChangedAction.Add &&
      e.NewItems is not null &&
      e.NewStartingIndex == Children.Count - e.NewItems.Count)
    {
      var prevCount = cachedCheckboxes.Count;
      var addedCount = 0;
      for (var i = 0; i < e.NewItems.Count; i += 1)
      {
        if (e.NewItems[i] is FsusCheckbox added)
        {
          cachedCheckboxes.Add(added);
          addedCount += 1;
        }
      }
      if (addedCount == 0)
      {
        return;
      }

      isSyncingChildren = true;
      var totalCount = cachedCheckboxes.Count;
      // Update previous last item's fsus-group-last class + sync newly added items in O(1);
      // coalesce prior items' SizeOfSet update so N sequential Adds stay O(N) instead of O(N^2).
      if (prevCount > 0)
      {
        FsusComponentClasses.Ensure(cachedCheckboxes[prevCount - 1], "fsus-group-last", false);
        sizeOfSetDirty = true;
        if (!sizeOfSetSyncQueued)
        {
          sizeOfSetSyncQueued = true;
          global::Avalonia.Threading.Dispatcher.UIThread.Post(
            FlushPendingSizeOfSet,
            global::Avalonia.Threading.DispatcherPriority.Loaded);
        }
      }
      for (var i = prevCount; i < totalCount; i += 1)
      {
        var checkbox = cachedCheckboxes[i];
        checkbox.OwnerGroup = this;
        if (checkbox.Size != Size)
        {
          checkbox.Size = Size;
        }
        var shouldBeChecked = selectedValueSet.Contains(checkbox.ItemValue);
        if (checkbox.IsChecked != shouldBeChecked)
        {
          checkbox.SetCheckedFromGroup(shouldBeChecked);
        }
        FsusSelectionGroupState.SyncChild(this, checkbox, i, totalCount, enabledBeforeGroupDisabled);
      }
      isSyncingChildren = false;
      return;
    }

    RebuildCheckboxCache();
    RefreshGroupState();
  }

  private void FlushPendingSizeOfSet()
  {
    sizeOfSetSyncQueued = false;
    if (!sizeOfSetDirty)
    {
      return;
    }
    sizeOfSetDirty = false;
    var totalCount = cachedCheckboxes.Count;
    for (var i = 0; i < totalCount; i += 1)
    {
      AutomationProperties.SetSizeOfSet(cachedCheckboxes[i], totalCount);
    }
  }

  private void RebuildCheckboxCache()
  {
    cachedCheckboxes.Clear();
    for (var i = 0; i < Children.Count; i += 1)
    {
      if (Children[i] is FsusCheckbox cb)
      {
        cachedCheckboxes.Add(cb);
      }
    }
  }

  internal void UpdateSelectionFromChild(FsusCheckbox checkbox)
  {
    if (isSyncingChildren || !checkbox.CachedIsEnabled || checkbox.CachedIsLoading)
    {
      SyncChildrenFromValues();
      return;
    }

    var count = 0;
    for (var i = 0; i < cachedCheckboxes.Count; i += 1)
    {
      if (cachedCheckboxes[i].CachedIsChecked == true)
      {
        count += 1;
      }
    }
    var normalized = count == 0 ? Array.Empty<object?>() : new object?[count];
    selectedValueSet.Clear();
    var pos = 0;
    for (var i = 0; i < cachedCheckboxes.Count; i += 1)
    {
      var child = cachedCheckboxes[i];
      if (child.CachedIsChecked == true)
      {
        var val = child.CachedItemValue;
        normalized[pos++] = val;
        selectedValueSet.Add(val);
      }
    }
    skipNextSelectedValuesSync = true;
    try
    {
      SetValue(SelectedValuesProperty, (IReadOnlyList<object?>)normalized);
    }
    finally
    {
      skipNextSelectedValuesSync = false;
    }
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (
      change.Property == SelectedValuesProperty &&
      change.OldValue is IReadOnlyList<object?> oldValue &&
      change.NewValue is IReadOnlyList<object?> newValue)
    {
      if (!skipNextSelectedValuesSync)
      {
        selectedValueSet.Clear();
        for (var i = 0; i < newValue.Count; i += 1)
        {
          selectedValueSet.Add(newValue[i]);
        }
        SyncChildrenFromValues();
      }
      if (!ListsEqual(oldValue, newValue))
      {
        SelectionChanged?.Invoke(
          this,
          new FsusSelectionChangedEventArgs(oldValue, newValue));
      }
    }

    if (
      change.Property == SizeProperty ||
      change.Property == IsEnabledProperty)
    {
      RefreshGroupState();
    }
  }

  private static bool ListsEqual(IReadOnlyList<object?> a, IReadOnlyList<object?> b)
  {
    if (a.Count != b.Count) return false;
    for (var i = 0; i < a.Count; i += 1)
    {
      if (!Equals(a[i], b[i])) return false;
    }
    return true;
  }

  private IReadOnlyList<object?> NormalizeSelectedValues(
    IEnumerable<object?> values)
  {
    var requested = new HashSet<object?>(values);
    if (requested.Count == 0 || cachedCheckboxes.Count == 0)
    {
      return Array.Empty<object?>();
    }
    var result = new List<object?>(Math.Min(requested.Count, cachedCheckboxes.Count));
    for (var i = 0; i < cachedCheckboxes.Count; i += 1)
    {
      var val = cachedCheckboxes[i].ItemValue;
      if (requested.Contains(val))
      {
        result.Add(val);
      }
    }
    return result.ToArray();
  }

  private void SyncChildrenFromValues()
  {
    isSyncingChildren = true;
    var count = cachedCheckboxes.Count;
    for (var index = 0; index < count; index++)
    {
      var checkbox = cachedCheckboxes[index];
      checkbox.OwnerGroup = this;
      if (checkbox.Size != Size)
      {
        checkbox.Size = Size;
      }
      var shouldBeChecked = selectedValueSet.Contains(checkbox.ItemValue);
      if (checkbox.IsChecked != shouldBeChecked)
      {
        checkbox.SetCheckedFromGroup(shouldBeChecked);
      }
      FsusSelectionGroupState.SyncChild(this, checkbox, index, count, enabledBeforeGroupDisabled);
    }
    isSyncingChildren = false;
  }

  private void SyncClasses()
  {
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
  }
}

public class FsusRadio : RadioButton
{
  public static readonly StyledProperty<object?> ItemValueProperty =
    AvaloniaProperty.Register<FsusRadio, object?>(nameof(ItemValue));

  public static readonly StyledProperty<FsusComponentSize> SizeProperty =
    AvaloniaProperty.Register<FsusRadio, FsusComponentSize>(
      nameof(Size),
      FsusComponentSize.Md);

  public static readonly StyledProperty<bool> IsLoadingProperty =
    AvaloniaProperty.Register<FsusRadio, bool>(nameof(IsLoading));

  public static readonly StyledProperty<string?> AccessibleNameProperty =
    AvaloniaProperty.Register<FsusRadio, string?>(nameof(AccessibleName));

  private bool? enabledBeforeLoading;
  private bool suppressGroupCallback;
  internal bool? CachedIsChecked = false;
  internal object? CachedItemValue;
  internal bool CachedIsEnabled = true;
  internal bool CachedIsLoading;

  internal FsusRadioGroup? OwnerGroup { get; set; }

  public FsusRadio()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-radio");
    AutomationProperties.SetAccessibilityView(this, AccessibilityView.Control);
    AutomationProperties.SetControlTypeOverride(
      this,
      AutomationControlType.RadioButton);
    SyncClasses();
    SyncAutomation();
  }

  public object? ItemValue
  {
    get => GetValue(ItemValueProperty);
    set => SetValue(ItemValueProperty, value);
  }

  public FsusComponentSize Size
  {
    get => GetValue(SizeProperty);
    set => SetValue(SizeProperty, value);
  }

  public bool IsLoading
  {
    get => GetValue(IsLoadingProperty);
    set => SetValue(IsLoadingProperty, value);
  }

  public string? AccessibleName
  {
    get => GetValue(AccessibleNameProperty);
    set => SetValue(AccessibleNameProperty, value);
  }

  public void SelectValue()
  {
    if (!CanSelect())
    {
      return;
    }

    if (OwnerGroup is not null)
    {
      OwnerGroup.SelectChild(this);
      return;
    }

    IsChecked = true;
  }

  protected bool HandleKey(Key key)
  {
    switch (key)
    {
      case Key.Space:
        SelectValue();
        return true;
      case Key.Left:
      case Key.Up:
        OwnerGroup?.SelectAdjacent(this, -1);
        return OwnerGroup is not null;
      case Key.Right:
      case Key.Down:
        OwnerGroup?.SelectAdjacent(this, 1);
        return OwnerGroup is not null;
      case Key.Home:
        OwnerGroup?.SelectFirst();
        return OwnerGroup is not null;
      case Key.End:
        OwnerGroup?.SelectLast();
        return OwnerGroup is not null;
      default:
        return false;
    }
  }

  internal void SetCheckedFromGroup(bool isChecked)
  {
    suppressGroupCallback = true;
    IsChecked = isChecked;
    suppressGroupCallback = false;
  }

  protected override void OnClick()
  {
    if (!CanSelect())
    {
      return;
    }

    SelectValue();
    base.OnClick();
  }

  protected override void OnKeyDown(KeyEventArgs e)
  {
    if (HandleKey(e.Key))
    {
      e.Handled = true;
      return;
    }

    base.OnKeyDown(e);
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (change.Property == ItemValueProperty)
    {
      var oldVal = CachedItemValue;
      CachedItemValue = change.NewValue;
      OwnerGroup?.OnChildItemValueChanged(this, oldVal, change.NewValue);
    }
    else if (change.Property == IsEnabledProperty)
    {
      CachedIsEnabled = change.NewValue is bool b && b;
    }
    else if (change.Property == IsLoadingProperty)
    {
      CachedIsLoading = change.NewValue is bool b && b;
    }

    if (
      change.Property == SizeProperty ||
      change.Property == IsLoadingProperty ||
      change.Property == IsEnabledProperty ||
      change.Property == IsCheckedProperty ||
      change.Property == IsKeyboardFocusWithinProperty)
    {
      if (change.Property == IsCheckedProperty)
      {
        CachedIsChecked = change.NewValue is bool b ? b : null;
      }
      SyncClasses();
    }

    if (
      change.Property == AccessibleNameProperty ||
      change.Property == IsLoadingProperty)
    {
      SyncAutomation();
    }

    if (change.Property == IsCheckedProperty)
    {
      SyncAutomation();
      if (
        !suppressGroupCallback &&
        CachedIsChecked == true &&
        OwnerGroup is not null)
      {
        OwnerGroup.SelectChild(this);
      }
    }
  }

  private bool CanSelect() => IsEnabled && !IsLoading;

  private void SyncClasses()
  {
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-checked", IsChecked == true);
    FsusComponentClasses.Ensure(this, "fsus-unchecked", IsChecked != true);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
    FsusComponentClasses.Ensure(this, "fsus-loading", IsLoading);
    FsusComponentClasses.Ensure(this, "fsus-focus-visible", IsKeyboardFocusWithin);

    FsusControlAvailability.SyncDisabled(this, IsLoading, ref enabledBeforeLoading);
  }

  private void SyncAutomation()
  {
    if (!string.IsNullOrWhiteSpace(AccessibleName))
    {
      AutomationProperties.SetName(this, AccessibleName!);
    }

    AutomationProperties.SetItemStatus(
      this,
      CachedIsChecked == true ? "checked" : "unchecked");
  }
}

public class FsusRadioGroup : StackPanel
{
  public static readonly StyledProperty<object?> SelectedValueProperty =
    AvaloniaProperty.Register<FsusRadioGroup, object?>(nameof(SelectedValue));

  public static readonly StyledProperty<FsusComponentSize> SizeProperty =
    AvaloniaProperty.Register<FsusRadioGroup, FsusComponentSize>(
      nameof(Size),
      FsusComponentSize.Md);

  private bool isSyncingChildren;
  private bool sizeOfSetSyncQueued;
  private bool sizeOfSetDirty;
  private readonly string groupName;
  private readonly Dictionary<FsusRadio, bool> enabledBeforeGroupDisabled = [];
  private readonly List<FsusRadio> cachedRadios = [];
  private readonly Dictionary<object, FsusRadio> radioByValue = [];
  private FsusRadio? nullValueRadio;
  private FsusRadio? lastSelectedRadio;
  private bool hasDuplicateValues;

  public FsusRadioGroup()
  {
    groupName = $"fsus-radio-group-{GetHashCode()}";
    FsusComponentClasses.SetBaseClasses(this, "fsus-radio-group");
    Spacing = 6;
    Children.CollectionChanged += OnChildrenCollectionChanged;
    SyncClasses();
  }

  public event EventHandler<FsusRadioSelectionChangedEventArgs>? SelectionChanged;

  public object? SelectedValue
  {
    get => GetValue(SelectedValueProperty);
    set => SetValue(SelectedValueProperty, value);
  }

  public FsusComponentSize Size
  {
    get => GetValue(SizeProperty);
    set => SetValue(SizeProperty, value);
  }

  public void RefreshGroupState()
  {
    SyncClasses();
    SyncChildrenFromValue();
  }

  private void OnChildrenCollectionChanged(
    object? sender,
    System.Collections.Specialized.NotifyCollectionChangedEventArgs e)
  {
    if (e.Action == System.Collections.Specialized.NotifyCollectionChangedAction.Add &&
      e.NewItems is not null &&
      e.NewStartingIndex == Children.Count - e.NewItems.Count)
    {
      var prevCount = cachedRadios.Count;
      var addedCount = 0;
      for (var i = 0; i < e.NewItems.Count; i += 1)
      {
        if (e.NewItems[i] is FsusRadio added)
        {
          cachedRadios.Add(added);
          RegisterRadioValue(added);
          addedCount += 1;
        }
      }
      if (addedCount == 0)
      {
        return;
      }

      isSyncingChildren = true;
      var totalCount = cachedRadios.Count;
      var selected = SelectedValue;
      var size = Size;
      if (prevCount > 0)
      {
        cachedRadios[prevCount - 1].Classes.Set("fsus-group-last", false);
        sizeOfSetDirty = true;
        if (!sizeOfSetSyncQueued)
        {
          sizeOfSetSyncQueued = true;
          global::Avalonia.Threading.Dispatcher.UIThread.Post(
            FlushPendingSizeOfSet,
            global::Avalonia.Threading.DispatcherPriority.Loaded);
        }
      }
      for (var i = prevCount; i < totalCount; i += 1)
      {
        var radio = cachedRadios[i];
        radio.OwnerGroup = this;
        if (radio.Size != size)
        {
          radio.Size = size;
        }
        if (!string.Equals(radio.GroupName, groupName, StringComparison.Ordinal))
        {
          radio.GroupName = groupName;
        }
        var shouldBeChecked = Equals(selected, radio.CachedItemValue);
        if (radio.CachedIsChecked != shouldBeChecked)
        {
          radio.SetCheckedFromGroup(shouldBeChecked);
        }
        if (shouldBeChecked)
        {
          lastSelectedRadio = radio;
        }
        FsusSelectionGroupState.SyncChild(this, radio, i, totalCount, enabledBeforeGroupDisabled);
      }
      isSyncingChildren = false;
      return;
    }

    RebuildRadioCache();
    RefreshGroupState();
  }

  private void RegisterRadioValue(FsusRadio radio)
  {
    var val = radio.CachedItemValue;
    if (val is null)
    {
      if (nullValueRadio is not null && !ReferenceEquals(nullValueRadio, radio))
      {
        hasDuplicateValues = true;
      }
      nullValueRadio ??= radio;
    }
    else if (!radioByValue.TryAdd(val, radio))
    {
      hasDuplicateValues = true;
    }
  }

  internal void OnChildItemValueChanged(FsusRadio radio, object? oldVal, object? newVal)
  {
    if (oldVal is null)
    {
      if (ReferenceEquals(nullValueRadio, radio))
      {
        nullValueRadio = null;
      }
    }
    else if (radioByValue.TryGetValue(oldVal, out var existing) && ReferenceEquals(existing, radio))
    {
      radioByValue.Remove(oldVal);
    }
    RegisterRadioValue(radio);
  }

  private void FlushPendingSizeOfSet()
  {
    sizeOfSetSyncQueued = false;
    if (!sizeOfSetDirty)
    {
      return;
    }
    sizeOfSetDirty = false;
    var totalCount = cachedRadios.Count;
    for (var i = 0; i < totalCount; i += 1)
    {
      AutomationProperties.SetSizeOfSet(cachedRadios[i], totalCount);
    }
  }

  private void RebuildRadioCache()
  {
    cachedRadios.Clear();
    radioByValue.Clear();
    nullValueRadio = null;
    hasDuplicateValues = false;
    lastSelectedRadio = null;
    for (var i = 0; i < Children.Count; i += 1)
    {
      if (Children[i] is FsusRadio r)
      {
        cachedRadios.Add(r);
        RegisterRadioValue(r);
      }
    }
  }

  public void SelectChild(FsusRadio radio)
  {
    if (isSyncingChildren || !radio.CachedIsEnabled || radio.CachedIsLoading)
    {
      SyncChildrenFromValue();
      return;
    }

    SelectedValue = radio.CachedItemValue;
  }

  public void SelectAdjacent(FsusRadio radio, int offset)
  {
    var enabled = new List<FsusRadio>(cachedRadios.Count);
    for (var i = 0; i < cachedRadios.Count; i += 1)
    {
      var r = cachedRadios[i];
      if (r.CachedIsEnabled && !r.CachedIsLoading)
      {
        enabled.Add(r);
      }
    }
    var index = enabled.IndexOf(radio);
    if (index < 0 || enabled.Count == 0)
    {
      return;
    }

    enabled[(index + offset + enabled.Count) % enabled.Count].SelectValue();
  }

  public void SelectFirst()
  {
    for (var i = 0; i < cachedRadios.Count; i += 1)
    {
      var r = cachedRadios[i];
      if (r.CachedIsEnabled && !r.CachedIsLoading)
      {
        r.SelectValue();
        return;
      }
    }
  }

  public void SelectLast()
  {
    for (var i = cachedRadios.Count - 1; i >= 0; i -= 1)
    {
      var r = cachedRadios[i];
      if (r.CachedIsEnabled && !r.CachedIsLoading)
      {
        r.SelectValue();
        return;
      }
    }
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (change.Property == SelectedValueProperty)
    {
      SyncSelectedRadioDelta(change.NewValue);
      if (!Equals(change.OldValue, change.NewValue))
      {
        SelectionChanged?.Invoke(
          this,
          new FsusRadioSelectionChangedEventArgs(
            change.OldValue,
            change.NewValue));
      }
    }

    if (
      change.Property == SizeProperty ||
      change.Property == IsEnabledProperty)
    {
      RefreshGroupState();
    }
  }

  private void SyncSelectedRadioDelta(object? newValue)
  {
    if (hasDuplicateValues)
    {
      SyncChildrenFromValue();
      return;
    }

    FsusRadio? nextSelected = newValue is null
      ? nullValueRadio
      : (radioByValue.TryGetValue(newValue, out var found) ? found : null);

    isSyncingChildren = true;
    if (lastSelectedRadio is not null && !ReferenceEquals(lastSelectedRadio, nextSelected))
    {
      if (lastSelectedRadio.CachedIsChecked == true)
      {
        lastSelectedRadio.SetCheckedFromGroup(false);
      }
    }
    if (nextSelected is not null && nextSelected.CachedIsChecked != true)
    {
      nextSelected.SetCheckedFromGroup(true);
    }
    lastSelectedRadio = nextSelected;
    isSyncingChildren = false;
  }

  private void SyncChildrenFromValue()
  {
    isSyncingChildren = true;
    var count = cachedRadios.Count;
    var selected = SelectedValue;
    var size = Size;
    lastSelectedRadio = null;
    for (var index = 0; index < count; index++)
    {
      var radio = cachedRadios[index];
      radio.OwnerGroup = this;
      if (radio.Size != size)
      {
        radio.Size = size;
      }
      if (!string.Equals(radio.GroupName, groupName, StringComparison.Ordinal))
      {
        radio.GroupName = groupName;
      }
      var shouldBeChecked = Equals(selected, radio.CachedItemValue);
      if (radio.CachedIsChecked != shouldBeChecked)
      {
        radio.SetCheckedFromGroup(shouldBeChecked);
      }
      if (shouldBeChecked)
      {
        lastSelectedRadio = radio;
      }
      FsusSelectionGroupState.SyncChild(this, radio, index, count, enabledBeforeGroupDisabled);
    }
    isSyncingChildren = false;
  }

  private void SyncClasses()
  {
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
  }
}

public class FsusSwitch : ToggleSwitch
{
  public static readonly StyledProperty<FsusComponentSize> SizeProperty =
    AvaloniaProperty.Register<FsusSwitch, FsusComponentSize>(
      nameof(Size),
      FsusComponentSize.Md);

  public static readonly StyledProperty<bool> IsLoadingProperty =
    AvaloniaProperty.Register<FsusSwitch, bool>(nameof(IsLoading));

  public static readonly StyledProperty<string?> AccessibleNameProperty =
    AvaloniaProperty.Register<FsusSwitch, string?>(nameof(AccessibleName));

  private bool? enabledBeforeLoading;

  public FsusSwitch()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-switch");
    SyncClasses();
    SyncAutomation();
  }

  public event EventHandler<FsusSwitchValueChangedEventArgs>? ValueChanged;

  public FsusComponentSize Size
  {
    get => GetValue(SizeProperty);
    set => SetValue(SizeProperty, value);
  }

  public bool IsLoading
  {
    get => GetValue(IsLoadingProperty);
    set => SetValue(IsLoadingProperty, value);
  }

  public string? AccessibleName
  {
    get => GetValue(AccessibleNameProperty);
    set => SetValue(AccessibleNameProperty, value);
  }

  public void ToggleValue()
  {
    if (!CanToggle())
    {
      return;
    }

    IsChecked = IsChecked != true;
  }

  protected bool HandleKey(Key key)
  {
    if (key != Key.Space)
    {
      return false;
    }

    ToggleValue();
    return true;
  }

  protected override void OnClick()
  {
    if (!CanToggle())
    {
      return;
    }

    base.OnClick();
  }

  protected override void OnKeyDown(KeyEventArgs e)
  {
    if (HandleKey(e.Key))
    {
      e.Handled = true;
      return;
    }

    base.OnKeyDown(e);
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (
      change.Property == SizeProperty ||
      change.Property == IsLoadingProperty ||
      change.Property == IsEnabledProperty ||
      change.Property == IsCheckedProperty ||
      change.Property == IsKeyboardFocusWithinProperty)
    {
      SyncClasses();
    }

    if (
      change.Property == AccessibleNameProperty ||
      change.Property == IsLoadingProperty)
    {
      SyncAutomation();
    }

    if (change.Property == IsCheckedProperty)
    {
      SyncAutomation();
      var oldValue = ToBool(change.OldValue);
      var newValue = ToBool(change.NewValue);
      if (oldValue != newValue)
      {
        ValueChanged?.Invoke(
          this,
          new FsusSwitchValueChangedEventArgs(oldValue, newValue));
      }
    }
  }

  private bool CanToggle() => IsEnabled && !IsLoading;

  private void SyncClasses()
  {
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-checked", IsChecked == true);
    FsusComponentClasses.Ensure(this, "fsus-unchecked", IsChecked != true);
    FsusComponentClasses.Ensure(this, "fsus-on", IsChecked == true);
    FsusComponentClasses.Ensure(this, "fsus-off", IsChecked != true);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
    FsusComponentClasses.Ensure(this, "fsus-loading", IsLoading);
    FsusComponentClasses.Ensure(this, "fsus-focus-visible", IsKeyboardFocusWithin);

    FsusControlAvailability.SyncDisabled(this, IsLoading, ref enabledBeforeLoading);
  }

  private void SyncAutomation()
  {
    if (!string.IsNullOrWhiteSpace(AccessibleName))
    {
      AutomationProperties.SetName(this, AccessibleName!);
    }

    AutomationProperties.SetAccessibilityView(this, AccessibilityView.Control);
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Button);
    AutomationProperties.SetClassNameOverride(this, "Switch");
    AutomationProperties.SetItemStatus(
      this,
      IsLoading ? "loading" : IsChecked == true ? "checked" : "unchecked");
  }

  private static bool ToBool(object? value) => value is bool boolValue && boolValue;
}

file static class FsusSelectionGroupState
{
  public static void SyncChild<TControl>(
    Control group,
    TControl child,
    int index,
    int count,
    Dictionary<TControl, bool> enabledBeforeGroupDisabled)
    where TControl : Control
  {
    FsusComponentClasses.Ensure(child, "fsus-grouped", true);
    FsusComponentClasses.Ensure(child, "fsus-group-first", index == 0);
    FsusComponentClasses.Ensure(child, "fsus-group-last", index == count - 1);
    FsusComponentClasses.Ensure(child, "fsus-disabled", !group.IsEnabled || !child.IsEnabled);
    FsusControlAvailability.SyncGroupChild(child, group.IsEnabled, enabledBeforeGroupDisabled);
    AutomationProperties.SetPositionInSet(child, index + 1);
    AutomationProperties.SetSizeOfSet(child, count);
  }
}
