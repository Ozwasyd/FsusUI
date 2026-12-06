using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.Threading;
using FsusUI.Avalonia.Overlay;
using System.Collections.ObjectModel;
using System.Collections.Specialized;
using System.Runtime.CompilerServices;

namespace FsusUI.Avalonia.Controls;

public sealed record FsusContextMenuRequest(
  string TargetKey,
  FsusTreeInteractionSource Source,
  Rect AnchorBounds,
  Control? Invoker = null);

public sealed class FsusContextMenuItemActivatedEventArgs(
  string targetKey,
  string actionKey) : EventArgs
{
  public string TargetKey { get; } = targetKey;
  public string ActionKey { get; } = actionKey;
}

public abstract class FsusContextMenuEntry(string className) : ContentControl
{
  internal FsusContextMenu? OwnerMenu { get; set; }

  protected string BaseClassName { get; } = className;

  protected override AutomationPeer OnCreateAutomationPeer() =>
    new ControlAutomationPeer(this);

  protected void InitializeEntry()
  {
    FsusComponentClasses.SetBaseClasses(this, BaseClassName);
  }
}

public class FsusContextMenuItem : FsusContextMenuEntry
{
  public static readonly StyledProperty<string> KeyProperty =
    AvaloniaProperty.Register<FsusContextMenuItem, string>(nameof(Key), string.Empty);

  public static readonly StyledProperty<object?> HeaderProperty =
    AvaloniaProperty.Register<FsusContextMenuItem, object?>(nameof(Header));

  public static readonly StyledProperty<object?> IconContentProperty =
    AvaloniaProperty.Register<FsusContextMenuItem, object?>(nameof(IconContent));

  public static readonly StyledProperty<string?> AcceleratorProperty =
    AvaloniaProperty.Register<FsusContextMenuItem, string?>(nameof(Accelerator));

  public static readonly StyledProperty<bool> IsDangerousProperty =
    AvaloniaProperty.Register<FsusContextMenuItem, bool>(nameof(IsDangerous));

  public FsusContextMenuItem() : base("fsus-context-menu-item")
  {
    InitializeEntry();
    Focusable = true;
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.MenuItem);
    SyncState();
  }

  public string Key
  {
    get => GetValue(KeyProperty);
    set => SetValue(KeyProperty, value);
  }

  public object? Header
  {
    get => GetValue(HeaderProperty);
    set => SetValue(HeaderProperty, value);
  }

  public object? IconContent
  {
    get => GetValue(IconContentProperty);
    set => SetValue(IconContentProperty, value);
  }

  public string? Accelerator
  {
    get => GetValue(AcceleratorProperty);
    set => SetValue(AcceleratorProperty, value);
  }

  public bool IsDangerous
  {
    get => GetValue(IsDangerousProperty);
    set => SetValue(IsDangerousProperty, value);
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (
      change.Property == HeaderProperty ||
      change.Property == IconContentProperty ||
      change.Property == AcceleratorProperty ||
      change.Property == IsDangerousProperty ||
      change.Property == IsEnabledProperty)
    {
      SyncState();
    }
  }

  protected override void OnPointerPressed(PointerPressedEventArgs e)
  {
    base.OnPointerPressed(e);
    if (
      e.Handled ||
      !IsEnabled ||
      !e.GetCurrentPoint(this).Properties.IsLeftButtonPressed ||
      OwnerMenu is null)
    {
      return;
    }

    e.Handled = true;
    _ = OwnerMenu.ChooseAsync(Key);
  }

  protected override void OnKeyDown(KeyEventArgs e)
  {
    base.OnKeyDown(e);
    if (
      e.Handled ||
      !IsEnabled ||
      e.Key is not (global::Avalonia.Input.Key.Enter or global::Avalonia.Input.Key.Space) ||
      OwnerMenu is null)
    {
      return;
    }

    e.Handled = true;
    _ = OwnerMenu.ChooseAsync(Key);
  }

  internal void SyncState()
  {
    FsusComponentClasses.Ensure(this, "fsus-dangerous", IsDangerous);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(null, Header));
    AutomationProperties.SetHelpText(this, Accelerator ?? string.Empty);
    AutomationProperties.SetItemStatus(
      this,
      IsEnabled
        ? IsDangerous ? "available, dangerous action" : "available"
        : "disabled");
  }
}

public class FsusContextMenuSeparator : FsusContextMenuEntry
{
  public FsusContextMenuSeparator() : base("fsus-context-menu-separator")
  {
    InitializeEntry();
    Focusable = false;
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Separator);
  }
}

public class FsusContextMenu : ContentControl, IFsusOverlayLifecycle
{
  private readonly ObservableCollection<FsusContextMenuEntry> items = [];
  private readonly List<FsusContextMenuItem> cachedMenuItems = [];
  private readonly Dictionary<string, FsusContextMenuItem> itemByKey = new(StringComparer.Ordinal);
  private FsusContextMenuItem? lastFocusedItem;
  private readonly StackPanel itemsPanel = new();
  private FsusOverlayHost? overlayHost;
  private string? accessibleName;

  public FsusContextMenu()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-context-menu");
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Menu);
    items.CollectionChanged += OnItemsChanged;
    Content = itemsPanel;
    SyncState();
  }

  public event EventHandler<FsusContextMenuItemActivatedEventArgs>? ItemActivated;

  public string? AccessibleName
  {
    get => accessibleName;
    set
    {
      if (accessibleName == value)
      {
        return;
      }

      accessibleName = value;
      SyncState();
    }
  }

  public IList<FsusContextMenuEntry> Items => items;
  public Size OverlaySize { get; set; } = new(200, 240);
  public Rect ViewportBounds { get; set; } = new(0, 0, 1920, 1080);
  public string FocusedKey { get; private set; } = string.Empty;
  public string TargetKey { get; private set; } = string.Empty;
  public string SelectedActionKey { get; private set; } = string.Empty;
  public Control? Invoker { get; private set; }
  public bool IsOpen { get; private set; }
  public FsusOverlayEntry? OverlayEntry { get; private set; }
  public FsusOverlayPlacement EffectivePlacement { get; private set; } =
    FsusOverlayPlacement.BottomStart;

  public FsusOverlayEntry Open(FsusOverlayHost host, FsusContextMenuRequest request)
  {
    ArgumentNullException.ThrowIfNull(host);
    ArgumentNullException.ThrowIfNull(request);
    if (!IsEnabled)
    {
      throw new InvalidOperationException("Context menu is disabled.");
    }

    if (
      IsOpen &&
      OverlayEntry is not null &&
      TargetKey == request.TargetKey &&
      ReferenceEquals(Invoker, request.Invoker) &&
      OverlayEntry.Options.AnchorBounds == request.AnchorBounds)
    {
      return OverlayEntry;
    }

    if (IsOpen)
    {
      CloseForRewire();
    }

    TargetKey = request.TargetKey;
    Invoker = request.Invoker;
    SelectedActionKey = string.Empty;
    return host.Open(this, new FsusOverlayOptions
    {
      IsModal = false,
      CloseOnEscape = true,
      CloseOnPointerOutside = true,
      RestoreFocusTo = request.Invoker,
      AnchorBounds = request.AnchorBounds,
      OverlaySize = OverlaySize,
      ViewportBounds = ViewportBounds,
      Placement = FsusOverlayPlacement.BottomStart,
      FocusScope = [.. SelectableItems()],
    });
  }

  internal void CloseForRewire()
  {
    if (OverlayEntry is not null && overlayHost is not null)
    {
      _ = overlayHost.CloseAsync(OverlayEntry);
    }
  }

  public ValueTask<bool> CloseAsync() =>
    OverlayEntry is null || overlayHost is null
      ? ValueTask.FromResult(false)
      : overlayHost.CloseAsync(OverlayEntry);

  public ValueTask<bool> HandleKeyAsync(Key key)
  {
    if (!IsOpen)
    {
      return ValueTask.FromResult(false);
    }

    switch (key)
    {
      case Key.Down:
        MoveFocus(1);
        return ValueTask.FromResult(true);
      case Key.Up:
        MoveFocus(-1);
        return ValueTask.FromResult(true);
      case Key.Home:
        FocusFirst();
        return ValueTask.FromResult(true);
      case Key.End:
        FocusLast();
        return ValueTask.FromResult(true);
      case Key.Enter:
      case Key.Space:
        return ChooseFocusedAsync();
      case Key.Escape:
        return CloseAsync();
      default:
        return ValueTask.FromResult(false);
    }
  }

  public void FocusFirst()
  {
    for (var i = 0; i < cachedMenuItems.Count; i += 1)
    {
      var item = cachedMenuItems[i];
      if (item.IsEnabled)
      {
        SetFocusedItem(item);
        item.Focus();
        return;
      }
    }
  }

  public void FocusLast()
  {
    for (var i = cachedMenuItems.Count - 1; i >= 0; i -= 1)
    {
      var item = cachedMenuItems[i];
      if (item.IsEnabled)
      {
        SetFocusedItem(item);
        item.Focus();
        return;
      }
    }
  }

  public void MoveFocus(int direction)
  {
    var count = cachedMenuItems.Count;
    if (count == 0)
    {
      return;
    }

    var currentIndex = -1;
    if (lastFocusedItem is not null && lastFocusedItem.Key == FocusedKey)
    {
      currentIndex = cachedMenuItems.IndexOf(lastFocusedItem);
    }
    if (currentIndex < 0 && !string.IsNullOrEmpty(FocusedKey))
    {
      for (var i = 0; i < count; i += 1)
      {
        if (cachedMenuItems[i].IsEnabled && cachedMenuItems[i].Key == FocusedKey)
        {
          currentIndex = i;
          break;
        }
      }
    }

    FsusContextMenuItem? target = null;
    if (currentIndex < 0)
    {
      for (var i = 0; i < count; i += 1)
      {
        if (cachedMenuItems[i].IsEnabled)
        {
          target = cachedMenuItems[i];
          break;
        }
      }
    }
    else
    {
      var step = direction >= 0 ? 1 : -1;
      var cursor = currentIndex;
      for (var tried = 0; tried < count; tried += 1)
      {
        cursor = (cursor + step + count) % count;
        if (cachedMenuItems[cursor].IsEnabled)
        {
          target = cachedMenuItems[cursor];
          break;
        }
      }
    }

    if (target is null)
    {
      return;
    }

    SetFocusedItem(target);
    target.Focus();
  }

  private void SetFocusedItem(FsusContextMenuItem? next)
  {
    var prev = lastFocusedItem;
    if (prev is not null && !ReferenceEquals(prev, next))
    {
      prev.Classes.Set("fsus-focused", false);
    }
    FocusedKey = next?.Key ?? string.Empty;
    lastFocusedItem = next;
    if (next is not null)
    {
      next.Classes.Set("fsus-focused", next.IsEnabled);
    }
  }

  protected override void OnKeyDown(KeyEventArgs e)
  {
    base.OnKeyDown(e);
    if (!e.Handled)
    {
      e.Handled = HandleKeyAsync(e.Key).GetAwaiter().GetResult();
    }
  }

  protected override void OnPointerPressed(PointerPressedEventArgs e)
  {
    base.OnPointerPressed(e);
    if (
      e.Handled ||
      !e.GetCurrentPoint(this).Properties.IsLeftButtonPressed)
    {
      return;
    }

    var point = e.GetPosition(itemsPanel);
    FsusContextMenuItem? item = null;
    for (var i = 0; i < cachedMenuItems.Count; i += 1)
    {
      var candidate = cachedMenuItems[i];
      if (candidate.IsEnabled && candidate.Bounds.Contains(point))
      {
        item = candidate;
        break;
      }
    }
    if (item is null)
    {
      return;
    }

    e.Handled = true;
    _ = ChooseAsync(item.Key);
  }

  public async ValueTask<bool> ChooseFocusedAsync() =>
    await ChooseAsync(FocusedKey);

  public async ValueTask<bool> ChooseAsync(string key)
  {
    FsusContextMenuItem? item = null;
    if (!string.IsNullOrEmpty(key) && itemByKey.TryGetValue(key, out var indexed) && indexed.Key == key)
    {
      item = indexed;
    }
    else
    {
      for (var i = 0; i < cachedMenuItems.Count; i += 1)
      {
        if (cachedMenuItems[i].Key == key)
        {
          item = cachedMenuItems[i];
          if (!string.IsNullOrEmpty(key)) itemByKey[key] = item;
          break;
        }
      }
    }
    if (item is null || !item.IsEnabled)
    {
      return false;
    }

    SelectedActionKey = key;
    ItemActivated?.Invoke(
      this,
      new FsusContextMenuItemActivatedEventArgs(TargetKey, key));
    SyncState();
    return await CloseAsync();
  }

  public void OnOverlayOpened(FsusOverlayEntry entry)
  {
    OverlayEntry = entry;
    overlayHost = entry.Content.Parent as FsusOverlayHost;
    IsOpen = true;
    EffectivePlacement = entry.Placement;
    FocusFirst();
    Dispatcher.UIThread.Post(
      () =>
      {
        if (IsOpen && TopLevel.GetTopLevel(this) is not null)
        {
          FocusFirst();
        }
      },
      DispatcherPriority.Input);
    SyncState();
  }

  public void OnOverlayClosed(FsusOverlayCloseReason reason)
  {
    OverlayEntry = null;
    overlayHost = null;
    IsOpen = false;
    SetFocusedItem(null);
    SyncState();
  }

  private List<FsusContextMenuItem> SelectableItems()
  {
    var list = new List<FsusContextMenuItem>(cachedMenuItems.Count);
    for (var i = 0; i < cachedMenuItems.Count; i += 1)
    {
      if (cachedMenuItems[i].IsEnabled)
      {
        list.Add(cachedMenuItems[i]);
      }
    }
    return list;
  }

  private void OnItemsChanged(object? sender, NotifyCollectionChangedEventArgs e)
  {
    if (e.Action == NotifyCollectionChangedAction.Add &&
      e.NewItems is not null &&
      e.NewStartingIndex == items.Count - e.NewItems.Count)
    {
      for (var i = 0; i < e.NewItems.Count; i += 1)
      {
        if (e.NewItems[i] is FsusContextMenuEntry entry)
        {
          entry.OwnerMenu = this;
          itemsPanel.Children.Add(entry);
          if (entry is FsusContextMenuItem menuItem)
          {
            cachedMenuItems.Add(menuItem);
            if (!string.IsNullOrEmpty(menuItem.Key))
            {
              itemByKey.TryAdd(menuItem.Key, menuItem);
            }
            var focused = menuItem.IsEnabled && menuItem.Key == FocusedKey && !string.IsNullOrEmpty(FocusedKey);
            if (focused)
            {
              SetFocusedItem(menuItem);
            }
          }
        }
      }
      return;
    }

    if (e.Action == NotifyCollectionChangedAction.Remove &&
      e.OldItems is not null &&
      e.OldStartingIndex >= 0 &&
      e.OldStartingIndex + e.OldItems.Count <= itemsPanel.Children.Count)
    {
      for (var i = 0; i < e.OldItems.Count; i += 1)
      {
        if (e.OldItems[i] is FsusContextMenuEntry entry)
        {
          entry.OwnerMenu = null;
          if (ReferenceEquals(entry, lastFocusedItem))
          {
            lastFocusedItem = null;
          }
        }
      }
      itemsPanel.Children.RemoveRange(e.OldStartingIndex, e.OldItems.Count);
      RebuildMenuItemCache();
      return;
    }

    for (var i = 0; i < itemsPanel.Children.Count; i += 1)
    {
      if (itemsPanel.Children[i] is FsusContextMenuEntry existing)
      {
        existing.OwnerMenu = null;
      }
    }

    itemsPanel.Children.Clear();
    lastFocusedItem = null;
    for (var i = 0; i < items.Count; i += 1)
    {
      var entry = items[i];
      entry.OwnerMenu = this;
      itemsPanel.Children.Add(entry);
    }

    RebuildMenuItemCache();
    SyncItems();
  }

  private void RebuildMenuItemCache()
  {
    cachedMenuItems.Clear();
    itemByKey.Clear();
    for (var i = 0; i < items.Count; i += 1)
    {
      if (items[i] is FsusContextMenuItem item)
      {
        cachedMenuItems.Add(item);
        if (!string.IsNullOrEmpty(item.Key))
        {
          itemByKey.TryAdd(item.Key, item);
        }
      }
    }
  }

  private void SyncItems()
  {
    lastFocusedItem = null;
    for (var i = 0; i < cachedMenuItems.Count; i += 1)
    {
      var item = cachedMenuItems[i];
      item.SyncState();
      var isFocused = item.IsEnabled && item.Key == FocusedKey && !string.IsNullOrEmpty(FocusedKey);
      FsusComponentClasses.Ensure(item, "fsus-focused", isFocused);
      if (isFocused)
      {
        lastFocusedItem = item;
      }
    }
  }

  private void SyncState()
  {
    FsusComponentClasses.Ensure(this, "fsus-open", IsOpen);
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(AccessibleName, TargetKey));
    AutomationProperties.SetItemStatus(
      this,
      IsOpen ? $"open menu" : "closed menu");
  }
}

public static class FsusContextMenuService
{
  private static readonly ConditionalWeakTable<Control, Registration> Registrations = [];

  public static void Attach(Control target, FsusContextMenu menu, FsusOverlayHost host)
  {
    ArgumentNullException.ThrowIfNull(target);
    ArgumentNullException.ThrowIfNull(menu);
    ArgumentNullException.ThrowIfNull(host);

    if (Registrations.TryGetValue(target, out var existing))
    {
      existing.Detach();
    }

    menu.CloseForRewire();
    var registration = new Registration(target, menu, host);
    Registrations.AddOrUpdate(target, registration);
    registration.Attach();
  }

  public static void Detach(Control target)
  {
    if (Registrations.TryGetValue(target, out var registration))
    {
      registration.Detach();
      Registrations.Remove(target);
    }
  }

  public static bool Request(Control target, FsusTreeInteractionSource source, Rect anchorBounds)
  {
    ArgumentNullException.ThrowIfNull(target);
    if (!Registrations.TryGetValue(target, out var registration) || !target.IsEnabled)
    {
      return false;
    }

    registration.Menu.Open(registration.Host, new FsusContextMenuRequest(
      string.Empty,
      source,
      anchorBounds,
      target));
    return true;
  }

  private sealed class Registration
  {
    public Registration(Control target, FsusContextMenu menu, FsusOverlayHost host)
    {
      Target = target;
      Menu = menu;
      Host = host;
    }

    public Control Target { get; }
    public FsusContextMenu Menu { get; }
    public FsusOverlayHost Host { get; }

    public void Attach()
    {
      Target.ContextRequested += HandleContextRequested;
      Target.KeyDown += HandleKeyDown;
    }

    public void Detach()
    {
      Target.ContextRequested -= HandleContextRequested;
      Target.KeyDown -= HandleKeyDown;
    }

    private void HandleContextRequested(object? sender, ContextRequestedEventArgs e)
    {
      e.Handled = true;
      if (e.TryGetPosition(Target, out var point))
      {
        OpenFrom(point);
        return;
      }

      Request(Target, FsusTreeInteractionSource.Keyboard, AnchorFor(Target));
    }

    private void HandleKeyDown(object? sender, KeyEventArgs e)
    {
      if (!Menu.IsOpen)
      {
        return;
      }

      var pending = Menu.HandleKeyAsync(e.Key);
      if (pending.IsCompleted)
      {
        e.Handled = pending.Result;
        return;
      }

      _ = CompleteKeyAsync(pending, e);
    }

    private static async Task CompleteKeyAsync(ValueTask<bool> pending, KeyEventArgs e) =>
      e.Handled = await pending;

    private void OpenFrom(Point point)
    {
      var offset = Target.TranslatePoint(point, Host) ?? point;
      Menu.Open(Host, new FsusContextMenuRequest(
        string.Empty,
        FsusTreeInteractionSource.Pointer,
        new Rect(offset, new Size(1, 1)),
        Target));
    }

    private Rect AnchorFor(Control target) =>
      target.TranslatePoint(new Point(0, 0), Host) is { } origin
        ? new Rect(origin, target.Bounds.Size)
        : new Rect(target.Bounds.Size);
  }
}
