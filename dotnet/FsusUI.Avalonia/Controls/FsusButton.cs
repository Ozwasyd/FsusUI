using Avalonia;
using Avalonia.Automation;
using Avalonia.Controls;
using Avalonia.Interactivity;
using Avalonia.Media;

namespace FsusUI.Avalonia.Controls;

public enum FsusButtonIconPlacement
{
  None,
  Leading,
  Trailing,
  IconOnly,
}

public class FsusButton : Button
{
  public static readonly RoutedEvent<RoutedEventArgs> ActivatedEvent =
    RoutedEvent.Register<FsusButton, RoutedEventArgs>(
      nameof(Activated),
      RoutingStrategies.Bubble);

  public static readonly StyledProperty<FsusComponentVariant> VariantProperty =
    AvaloniaProperty.Register<FsusButton, FsusComponentVariant>(
      nameof(Variant),
      FsusComponentVariant.Default);

  public static readonly StyledProperty<FsusComponentSize> SizeProperty =
    AvaloniaProperty.Register<FsusButton, FsusComponentSize>(
      nameof(Size),
      FsusComponentSize.Md);

  public static readonly StyledProperty<bool> IsLoadingProperty =
    AvaloniaProperty.Register<FsusButton, bool>(nameof(IsLoading));

  public static readonly StyledProperty<bool> IsPlainProperty =
    AvaloniaProperty.Register<FsusButton, bool>(nameof(IsPlain));

  public static readonly StyledProperty<bool> IsRoundProperty =
    AvaloniaProperty.Register<FsusButton, bool>(nameof(IsRound));

  public static readonly StyledProperty<bool> IsCircleProperty =
    AvaloniaProperty.Register<FsusButton, bool>(nameof(IsCircle));

  public static readonly StyledProperty<bool> IsTextButtonProperty =
    AvaloniaProperty.Register<FsusButton, bool>(nameof(IsTextButton));

  public static readonly StyledProperty<bool> IsLinkProperty =
    AvaloniaProperty.Register<FsusButton, bool>(nameof(IsLink));

  public static readonly StyledProperty<bool> IsInlineActionProperty =
    AvaloniaProperty.Register<FsusButton, bool>(nameof(IsInlineAction));

  public static readonly StyledProperty<bool> MotionHooksEnabledProperty =
    AvaloniaProperty.Register<FsusButton, bool>(
      nameof(MotionHooksEnabled),
      true);

  public static readonly StyledProperty<FsusButtonIconPlacement> IconPlacementProperty =
    AvaloniaProperty.Register<FsusButton, FsusButtonIconPlacement>(
      nameof(IconPlacement),
      FsusButtonIconPlacement.None);

  public static readonly StyledProperty<string?> AccessibleNameProperty =
    AvaloniaProperty.Register<FsusButton, string?>(nameof(AccessibleName));

  public static readonly StyledProperty<IBrush?> CustomBackgroundProperty =
    AvaloniaProperty.Register<FsusButton, IBrush?>(nameof(CustomBackground));

  public static readonly StyledProperty<IBrush?> CustomForegroundProperty =
    AvaloniaProperty.Register<FsusButton, IBrush?>(nameof(CustomForeground));

  public static readonly StyledProperty<IBrush?> CustomBorderBrushProperty =
    AvaloniaProperty.Register<FsusButton, IBrush?>(nameof(CustomBorderBrush));

  private bool? enabledBeforeLoading;
  private AvaloniaProperty? pendingClassProperty;

  public event EventHandler<RoutedEventArgs> Activated
  {
    add => AddHandler(ActivatedEvent, value);
    remove => RemoveHandler(ActivatedEvent, value);
  }

  public FsusButton()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-button");
    SyncClasses();
  }

  public FsusComponentVariant Variant
  {
    get => GetValue(VariantProperty);
    set => SetValue(VariantProperty, value);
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

  public bool IsPlain
  {
    get => GetValue(IsPlainProperty);
    set => SetValue(IsPlainProperty, value);
  }

  public bool IsRound
  {
    get => GetValue(IsRoundProperty);
    set => SetValue(IsRoundProperty, value);
  }

  public bool IsCircle
  {
    get => GetValue(IsCircleProperty);
    set => SetValue(IsCircleProperty, value);
  }

  public bool IsTextButton
  {
    get => GetValue(IsTextButtonProperty);
    set => SetValue(IsTextButtonProperty, value);
  }

  public bool IsLink
  {
    get => GetValue(IsLinkProperty);
    set => SetValue(IsLinkProperty, value);
  }

  public bool IsInlineAction
  {
    get => GetValue(IsInlineActionProperty);
    set => SetValue(IsInlineActionProperty, value);
  }

  public bool MotionHooksEnabled
  {
    get => GetValue(MotionHooksEnabledProperty);
    set => SetValue(MotionHooksEnabledProperty, value);
  }

  public FsusButtonIconPlacement IconPlacement
  {
    get => GetValue(IconPlacementProperty);
    set => SetValue(IconPlacementProperty, value);
  }

  public string? AccessibleName
  {
    get => GetValue(AccessibleNameProperty);
    set => SetValue(AccessibleNameProperty, value);
  }

  public IBrush? CustomBackground
  {
    get => GetValue(CustomBackgroundProperty);
    set => SetValue(CustomBackgroundProperty, value);
  }

  public IBrush? CustomForeground
  {
    get => GetValue(CustomForegroundProperty);
    set => SetValue(CustomForegroundProperty, value);
  }

  public IBrush? CustomBorderBrush
  {
    get => GetValue(CustomBorderBrushProperty);
    set => SetValue(CustomBorderBrushProperty, value);
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (
      change.Property == VariantProperty ||
      change.Property == SizeProperty ||
      change.Property == IsLoadingProperty ||
      change.Property == IsPlainProperty ||
      change.Property == IsRoundProperty ||
      change.Property == IsCircleProperty ||
      change.Property == IsTextButtonProperty ||
      change.Property == IsLinkProperty ||
      change.Property == IsInlineActionProperty ||
      change.Property == MotionHooksEnabledProperty ||
      change.Property == IconPlacementProperty ||
      change.Property == IsEnabledProperty)
    {
      pendingClassProperty = change.Property;
      try
      {
        SyncClasses();
      }
      finally
      {
        pendingClassProperty = null;
      }
    }

    if (change.Property == AccessibleNameProperty)
    {
      SyncAutomation();
    }

    if (
      change.Property == CustomBackgroundProperty ||
      change.Property == CustomForegroundProperty ||
      change.Property == CustomBorderBrushProperty)
    {
      ApplyCustomBrushes();
    }
  }

  protected override void OnClick()
  {
    if (IsLoading || !IsEnabled)
    {
      return;
    }

    base.OnClick();
    RaiseEvent(new RoutedEventArgs(ActivatedEvent));
  }

  protected void SyncClasses()
  {
    var prop = pendingClassProperty;
    if (prop is null || prop == VariantProperty)
    {
      FsusComponentClasses.SyncVariant(this, Variant);
    }
    if (prop is null || prop == SizeProperty)
    {
      FsusComponentClasses.SyncSize(this, Size);
    }
    if (prop is null || prop == IsLoadingProperty)
    {
      var isLoading = IsLoading;
      FsusComponentClasses.Ensure(this, "fsus-loading", isLoading);
      FsusControlAvailability.SyncDisabled(this, isLoading, ref enabledBeforeLoading);
    }
    if (prop is null || prop == IsEnabledProperty)
    {
      FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
    }
    if (prop is null || prop == IsPlainProperty)
    {
      FsusComponentClasses.Ensure(this, "fsus-plain", IsPlain);
    }
    if (prop is null || prop == IsRoundProperty)
    {
      FsusComponentClasses.Ensure(this, "fsus-round", IsRound);
    }
    if (prop is null || prop == IsCircleProperty)
    {
      FsusComponentClasses.Ensure(this, "fsus-circle", IsCircle);
    }
    if (prop is null || prop == IsTextButtonProperty)
    {
      FsusComponentClasses.Ensure(this, "fsus-text-button", IsTextButton);
    }
    if (prop is null || prop == IsLinkProperty)
    {
      FsusComponentClasses.Ensure(this, "fsus-link", IsLink);
    }
    if (prop is null || prop == IsInlineActionProperty)
    {
      FsusComponentClasses.Ensure(this, "fsus-inline-action", IsInlineAction);
    }
    if (prop is null || prop == MotionHooksEnabledProperty)
    {
      var motionHooksEnabled = MotionHooksEnabled;
      FsusComponentClasses.Ensure(this, "fsus-motion", motionHooksEnabled);
      FsusComponentClasses.Ensure(this, "fsus-motionless", !motionHooksEnabled);
    }
    if (prop is null || prop == IconPlacementProperty)
    {
      FsusComponentClasses.SyncIconPlacement(this, IconPlacement);
    }
  }

  private void SyncAutomation()
  {
    if (!string.IsNullOrWhiteSpace(AccessibleName))
    {
      AutomationProperties.SetName(this, AccessibleName!);
    }
  }

  private void ApplyCustomBrushes()
  {
    if (CustomBackground is not null)
    {
      Background = CustomBackground;
    }

    if (CustomForeground is not null)
    {
      Foreground = CustomForeground;
    }

    if (CustomBorderBrush is not null)
    {
      BorderBrush = CustomBorderBrush;
    }
  }
}

public class FsusButtonGroup : StackPanel
{
  public static readonly StyledProperty<FsusComponentVariant> VariantProperty =
    AvaloniaProperty.Register<FsusButtonGroup, FsusComponentVariant>(
      nameof(Variant),
      FsusComponentVariant.Default);

  public static readonly StyledProperty<FsusComponentSize> SizeProperty =
    AvaloniaProperty.Register<FsusButtonGroup, FsusComponentSize>(
      nameof(Size),
      FsusComponentSize.Md);

  private readonly Dictionary<FsusButton, bool> enabledBeforeGroupDisabled = [];
  private readonly List<FsusButton> cachedButtons = [];

  public FsusButtonGroup()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-button-group");
    Orientation = global::Avalonia.Layout.Orientation.Horizontal;
    Spacing = 0;
    Children.CollectionChanged += OnChildrenCollectionChanged;
    SyncClasses();
  }

  public FsusComponentVariant Variant
  {
    get => GetValue(VariantProperty);
    set => SetValue(VariantProperty, value);
  }

  public FsusComponentSize Size
  {
    get => GetValue(SizeProperty);
    set => SetValue(SizeProperty, value);
  }

  private void OnChildrenCollectionChanged(
    object? sender,
    System.Collections.Specialized.NotifyCollectionChangedEventArgs e)
  {
    if (e.Action == System.Collections.Specialized.NotifyCollectionChangedAction.Add &&
      e.NewItems is not null &&
      e.NewStartingIndex == Children.Count - e.NewItems.Count)
    {
      var prevCount = cachedButtons.Count;
      var addedCount = 0;
      for (var i = 0; i < e.NewItems.Count; i += 1)
      {
        if (e.NewItems[i] is FsusButton added)
        {
          cachedButtons.Add(added);
          addedCount += 1;
        }
      }
      if (addedCount == 0)
      {
        return;
      }

      var totalCount = cachedButtons.Count;
      var size = Size;
      var variant = Variant;
      var isEnabled = IsEnabled;

      if (prevCount > 0)
      {
        var prevLast = cachedButtons[prevCount - 1];
        prevLast.Classes.Set("fsus-group-single", false);
        prevLast.Classes.Set("fsus-group-first", prevCount == 1);
        prevLast.Classes.Set("fsus-group-middle", prevCount > 1);
        prevLast.Classes.Set("fsus-group-last", false);
      }

      for (var index = prevCount; index < totalCount; index += 1)
      {
        var button = cachedButtons[index];
        if (button.Size != size)
        {
          button.Size = size;
        }
        if (variant != FsusComponentVariant.Default && button.Variant != variant)
        {
          button.Variant = variant;
        }
        button.Classes.Set("fsus-grouped", true);
        button.Classes.Set("fsus-group-single", totalCount == 1);
        button.Classes.Set("fsus-group-first", totalCount > 1 && index == 0);
        button.Classes.Set("fsus-group-middle", totalCount > 2 && index > 0 && index < totalCount - 1);
        button.Classes.Set("fsus-group-last", totalCount > 1 && index == totalCount - 1);
        FsusControlAvailability.SyncGroupChild(button, isEnabled, enabledBeforeGroupDisabled);
      }
      return;
    }

    RebuildButtonCache();
    RefreshGroupState();
  }

  private void RebuildButtonCache()
  {
    cachedButtons.Clear();
    for (var i = 0; i < Children.Count; i += 1)
    {
      if (Children[i] is FsusButton btn)
      {
        cachedButtons.Add(btn);
      }
    }
  }

  public void RefreshGroupState()
  {
    SyncClasses();

    if (cachedButtons.Count == 0 && Children.Count > 0)
    {
      RebuildButtonCache();
    }
    var count = cachedButtons.Count;
    var size = Size;
    var variant = Variant;
    var isEnabled = IsEnabled;
    for (var index = 0; index < count; index++)
    {
      var button = cachedButtons[index];
      if (button.Size != size)
      {
        button.Size = size;
      }
      if (variant != FsusComponentVariant.Default && button.Variant != variant)
      {
        button.Variant = variant;
      }
      FsusComponentClasses.Ensure(button, "fsus-grouped", true);
      FsusComponentClasses.Ensure(
        button,
        "fsus-group-single",
        count == 1);
      FsusComponentClasses.Ensure(
        button,
        "fsus-group-first",
        count > 1 && index == 0);
      FsusComponentClasses.Ensure(
        button,
        "fsus-group-middle",
        count > 2 && index > 0 && index < count - 1);
      FsusComponentClasses.Ensure(
        button,
        "fsus-group-last",
        count > 1 && index == count - 1);

      FsusControlAvailability.SyncGroupChild(button, isEnabled, enabledBeforeGroupDisabled);
    }
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (
      change.Property == VariantProperty ||
      change.Property == SizeProperty ||
      change.Property == IsEnabledProperty)
    {
      RefreshGroupState();
    }
  }

  private void SyncClasses()
  {
    FsusComponentClasses.SyncVariant(this, Variant);
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
  }
}
