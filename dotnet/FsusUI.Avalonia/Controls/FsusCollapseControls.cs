using System.Collections.Specialized;

using Avalonia;
using Avalonia.Automation;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.LogicalTree;
using Avalonia.VisualTree;

namespace FsusUI.Avalonia.Controls;

public sealed class FsusCollapseValueChangedEventArgs(
  IReadOnlyList<object?> oldActiveNames,
  IReadOnlyList<object?> newActiveNames) : EventArgs
{
  public IReadOnlyList<object?> OldActiveNames { get; } = oldActiveNames;

  public IReadOnlyList<object?> NewActiveNames { get; } = newActiveNames;
}

/// <summary>
/// Avalonia counterpart of the Vue <c>ElCollapse</c> family. Mirrors the Web
/// behavioral contract (accordion + active model value + change event) without
/// adopting Element Plus type/class names.
/// </summary>
public class FsusCollapse : ContentControl
{
  public static readonly StyledProperty<bool> AccordionProperty =
    AvaloniaProperty.Register<FsusCollapse, bool>(nameof(Accordion));

  public static readonly StyledProperty<IReadOnlyList<object?>> ActiveNamesProperty =
    AvaloniaProperty.Register<FsusCollapse, IReadOnlyList<object?>>(
      nameof(ActiveNames),
      Array.Empty<object?>());

  private INotifyCollectionChanged? activeNamesNotifier;
  private bool isLogicallyAttached;

  public FsusCollapse()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-collapse");
  }

  public event EventHandler<FsusCollapseValueChangedEventArgs>? ValueChanged;

  public bool Accordion
  {
    get => GetValue(AccordionProperty);
    set => SetValue(AccordionProperty, value);
  }

  public IReadOnlyList<object?> ActiveNames
  {
    get => GetValue(ActiveNamesProperty);
    set => SetValue(ActiveNamesProperty, value);
  }

  internal bool IsActive(object? itemKey)
  {
    var active = ActiveNames;
    for (var i = 0; i < active.Count; i += 1)
    {
      if (Equals(active[i], itemKey))
      {
        return true;
      }
    }

    return false;
  }

  internal void RequestToggle(object? itemKey)
  {
    var current = ActiveNames;
    var active = IsActive(itemKey);
    IReadOnlyList<object?> next;
    if (Accordion)
    {
      next = active
        ? Array.Empty<object?>()
        : new object?[] { itemKey };
    }
    else
    {
      var list = new List<object?>(current.Count + (active ? 0 : 1));
      for (var i = 0; i < current.Count; i += 1)
      {
        list.Add(current[i]);
      }
      if (active)
      {
        list.Remove(itemKey);
      }
      else
      {
        list.Add(itemKey);
      }
      next = list;
    }

    if (AreSameActiveSet(current, next))
    {
      return;
    }

    SetCurrentValue(ActiveNamesProperty, next);
    ValueChanged?.Invoke(
      this,
      new FsusCollapseValueChangedEventArgs(current, next));
  }

  private static bool AreSameActiveSet(
    IReadOnlyList<object?> current,
    IReadOnlyList<object?> next)
  {
    if (next.Count != current.Count)
    {
      return false;
    }

    if (next.Count == 0)
    {
      return true;
    }

    if (next.Count == 1)
    {
      return Equals(next[0], current[0]);
    }

    for (var i = 0; i < next.Count; i += 1)
    {
      var found = false;
      for (var j = 0; j < current.Count; j += 1)
      {
        if (Equals(next[i], current[j]))
        {
          found = true;
          break;
        }
      }
      if (!found)
      {
        return false;
      }
    }

    return true;
  }

  private void SyncChildren()
  {
    var active = ActiveNames;
    HashSet<object?>? activeSet = active.Count > 1 ? new HashSet<object?>(active) : null;
    SyncOwnedChildren(this, active, activeSet);
  }

  private static void SyncOwnedChildren(
    ILogical parent,
    IReadOnlyList<object?> active,
    HashSet<object?>? activeSet)
  {
    var children = parent.LogicalChildren;
    var count = children.Count;
    for (var i = 0; i < count; i += 1)
    {
      var child = children[i];
      if (child is FsusCollapse)
      {
        continue;
      }

      if (child is FsusCollapseItem item)
      {
        var itemKey = item.CachedItemKey;
        var isActive = activeSet is not null
          ? activeSet.Contains(itemKey)
          : active.Count == 1 && Equals(active[0], itemKey);
        item.SetIsActiveFromParent(isActive);
        continue;
      }

      SyncOwnedChildren(child, active, activeSet);
    }
  }

  private void BindActiveNamesNotifications()
  {
    if (activeNamesNotifier is not null)
    {
      activeNamesNotifier.CollectionChanged -= OnActiveNamesCollectionChanged;
    }

    activeNamesNotifier = isLogicallyAttached ? ActiveNames as INotifyCollectionChanged : null;
    if (activeNamesNotifier is not null)
    {
      activeNamesNotifier.CollectionChanged += OnActiveNamesCollectionChanged;
    }
  }

  private void OnActiveNamesCollectionChanged(object? sender, NotifyCollectionChangedEventArgs e)
  {
    SyncChildren();
  }

  protected override void OnAttachedToLogicalTree(LogicalTreeAttachmentEventArgs e)
  {
    base.OnAttachedToLogicalTree(e);
    isLogicallyAttached = true;
    BindActiveNamesNotifications();
    SyncChildren();
  }

  protected override void OnDetachedFromLogicalTree(LogicalTreeAttachmentEventArgs e)
  {
    isLogicallyAttached = false;
    BindActiveNamesNotifications();
    base.OnDetachedFromLogicalTree(e);
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);
    if (change.Property == ActiveNamesProperty)
    {
      BindActiveNamesNotifications();
      SyncChildren();
    }

    if (change.Property == AccordionProperty || change.Property == ActiveNamesProperty)
    {
      FsusComponentClasses.Ensure(this, "fsus-accordion", Accordion);
    }
  }
}

/// <summary>
/// Avalonia counterpart of the Vue <c>ElCollapseItem</c> family. Presents a
/// heading (toggle region) plus an expandable content area, and mirrors the
/// Web contract's title/itemKey/disabled/isActive semantics. The key is named
/// <see cref="ItemKey"/> to follow Avalonia naming style rather than Element
/// Plus <c>name</c>.
/// </summary>
public class FsusCollapseItem : ContentControl
{
  public static readonly StyledProperty<string> TitleProperty =
    AvaloniaProperty.Register<FsusCollapseItem, string>(
      nameof(Title),
      string.Empty);

  public static readonly StyledProperty<object?> ItemKeyProperty =
    AvaloniaProperty.Register<FsusCollapseItem, object?>(nameof(ItemKey));

  public static readonly StyledProperty<bool> DisabledProperty =
    AvaloniaProperty.Register<FsusCollapseItem, bool>(nameof(Disabled));

  public static readonly StyledProperty<bool> IsActiveProperty =
    AvaloniaProperty.Register<FsusCollapseItem, bool>(nameof(IsActive));

  private object? cachedItemKey;
  private bool cachedIsActive;
  private string? lastAutomationName;
  private string? lastHelpText;

  internal object? CachedItemKey => cachedItemKey;

  public FsusCollapseItem()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-collapse-item");
    SyncClasses();
    SyncAutomation();
  }

  public string Title
  {
    get => GetValue(TitleProperty);
    set => SetValue(TitleProperty, value);
  }

  public object? ItemKey
  {
    get => GetValue(ItemKeyProperty);
    set => SetValue(ItemKeyProperty, value);
  }

  public bool Disabled
  {
    get => GetValue(DisabledProperty);
    set => SetValue(DisabledProperty, value);
  }

  public bool IsActive
  {
    get => GetValue(IsActiveProperty);
    set => SetValue(IsActiveProperty, value);
  }

  protected override void OnPointerPressed(PointerPressedEventArgs e)
  {
    base.OnPointerPressed(e);
    if (Disabled)
    {
      return;
    }

    if (e.Source is Visual source)
    {
      FsusCollapseItem? owner = null;
      for (Visual? v = source; v is not null; v = v.GetVisualParent())
      {
        if (v is Border border &&
            border.Name == "PART_Content" &&
            ReferenceEquals(border.TemplatedParent, this))
        {
          return;
        }

        if (owner is null && v is FsusCollapseItem item)
        {
          owner = item;
          if (!ReferenceEquals(owner, this))
          {
            return;
          }
        }

        if (ReferenceEquals(v, this))
        {
          break;
        }
      }
    }

    var parent = this.FindLogicalAncestorOfType<FsusCollapse>();
    if (parent is not null)
    {
      parent.RequestToggle(cachedItemKey);
    }
  }

  internal void SetIsActiveFromParent(bool active)
  {
    if (cachedIsActive == active)
    {
      return;
    }
    SetCurrentValue(IsActiveProperty, active);
  }

  protected override void OnAttachedToLogicalTree(LogicalTreeAttachmentEventArgs e)
  {
    base.OnAttachedToLogicalTree(e);
    var parent = this.FindLogicalAncestorOfType<FsusCollapse>();
    if (parent is not null)
    {
      SetIsActiveFromParent(parent.IsActive(cachedItemKey));
    }
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);
    if (change.Property == ItemKeyProperty)
    {
      cachedItemKey = change.NewValue;
      var parent = this.FindLogicalAncestorOfType<FsusCollapse>();
      if (parent is not null)
      {
        SetIsActiveFromParent(parent.IsActive(cachedItemKey));
      }
      SyncAutomation();
    }
    else if (change.Property == IsActiveProperty)
    {
      cachedIsActive = change.GetNewValue<bool>();
      SyncClasses();
      SyncAutomation();
    }
    else if (change.Property == DisabledProperty)
    {
      SyncClasses();
    }
    else if (change.Property == TitleProperty)
    {
      SyncAutomation();
    }
  }

  private void SyncClasses()
  {
    FsusComponentClasses.Ensure(this, "fsus-active", cachedIsActive);
    FsusComponentClasses.Ensure(this, "fsus-disabled", Disabled);
  }

  private void SyncAutomation()
  {
    var title = Title;
    var name = string.IsNullOrEmpty(title) ? (cachedItemKey?.ToString() ?? string.Empty) : title;
    if (!string.Equals(lastAutomationName, name, StringComparison.Ordinal))
    {
      lastAutomationName = name;
      AutomationProperties.SetName(this, name);
    }
    var helpText = cachedIsActive ? "Expanded" : "Collapsed";
    if (!string.Equals(lastHelpText, helpText, StringComparison.Ordinal))
    {
      lastHelpText = helpText;
      AutomationProperties.SetHelpText(this, helpText);
    }
  }
}
