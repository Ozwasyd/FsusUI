using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.Threading;
using Avalonia.VisualTree;
using System.Collections.ObjectModel;
using System.Collections.Specialized;
using System.Globalization;

namespace FsusUI.Avalonia.Controls;

public class FsusMenu : Menu
{
  public static readonly StyledProperty<string?> AccessibleNameProperty =
    AvaloniaProperty.Register<FsusMenu, string?>(nameof(AccessibleName));

  public static readonly StyledProperty<bool> IsCollapsedProperty =
    AvaloniaProperty.Register<FsusMenu, bool>(nameof(IsCollapsed));

  private static int menuTreeMutationVersion;

  private readonly MenuNodeList items = new();
  private readonly HashSet<string> activatedKeys = [];
  private readonly List<FsusMenuNode> visibleScratch = [];
  private Dictionary<string, FsusMenuNode>? nodeByKey;
  private int indexedTreeVersion = -1;
  private int syncedTreeVersion = -1;
  private bool hasDuplicateKeys;
  private FsusMenuNode? lastFocusedNode;
  private string? lastMenuName;
  private string? lastMenuItemStatus;

  public FsusMenu()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-menu");
    Focusable = true;
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Menu);
    SyncState();
  }

  public new event EventHandler<FsusNavigationSelectionChangedEventArgs>? SelectionChanged;

  public new IList<FsusMenuNode> Items => items;

  public string SelectedKey { get; private set; } = string.Empty;

  public string FocusedKey { get; private set; } = string.Empty;

  public bool HasOpenPopupSurface { get; private set; }

  public string? AccessibleName
  {
    get => GetValue(AccessibleNameProperty);
    set => SetValue(AccessibleNameProperty, value);
  }

  public bool IsCollapsed
  {
    get => GetValue(IsCollapsedProperty);
    set => SetValue(IsCollapsedProperty, value);
  }

  public void SelectKey(string key)
  {
    var node = FindNode(key);
    if (node is null || !node.IsEnabled)
    {
      SyncState();
      return;
    }

    SelectNode(node);
  }

  protected void HandleKey(Key key)
  {
    switch (key)
    {
      case Key.Down:
        MoveFocus(1);
        break;
      case Key.Up:
        MoveFocus(-1);
        break;
      case Key.Home:
        FocusFirst();
        break;
      case Key.End:
        FocusLast();
        break;
      case Key.Enter:
      case Key.Space:
        ActivateFocused();
        break;
      case Key.Escape:
        HasOpenPopupSurface = false;
        SyncState();
        break;
    }
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (
      change.Property == AccessibleNameProperty ||
      change.Property == IsCollapsedProperty)
    {
      SyncState();
    }
  }

  internal static void NotifyMenuTreeMutated() =>
    Interlocked.Increment(ref menuTreeMutationVersion);

  private void SelectNode(FsusMenuNode node)
  {
    SelectedKey = node.Key;
    FocusedKey = node.Key;
    activatedKeys.Add(node.Key);
    if (node is FsusSubMenu submenu)
    {
      submenu.IsOpen = true;
      HasOpenPopupSurface = IsCollapsed;
    }

    var currentVersion = Volatile.Read(ref menuTreeMutationVersion);
    if (syncedTreeVersion == currentVersion && !hasDuplicateKeys)
    {
      SyncMenuSelfState();
      if (lastFocusedNode is not null && !ReferenceEquals(lastFocusedNode, node))
      {
        lastFocusedNode.IsFocusedWithinMenu = false;
        lastFocusedNode.Classes.Set("fsus-focused", false);
      }

      var wasFocused = node.IsFocusedWithinMenu;
      node.IsFocusedWithinMenu = true;
      if (!node.IsSelected)
      {
        node.IsSelected = true;
      }
      else if (!wasFocused)
      {
        node.Classes.Set("fsus-focused", true);
      }
      lastFocusedNode = node;
    }
    else
    {
      SyncState();
    }

    SelectionChanged?.Invoke(this, new FsusNavigationSelectionChangedEventArgs(node.Key));
  }

  private void ActivateFocused()
  {
    var node = FindNode(FocusedKey);
    if (node is null || !node.IsEnabled)
    {
      return;
    }

    SelectNode(node);
    if (node is FsusSubMenu submenu)
    {
      FsusMenuNode? firstEnabled = null;
      var subItems = submenu.InternalItems;
      for (var i = 0; i < subItems.Count; i += 1)
      {
        if (subItems[i].IsEnabled)
        {
          firstEnabled = subItems[i];
          break;
        }
      }
      SetFocusedNode(firstEnabled ?? submenu);
    }
  }

  private void MoveFocus(int direction)
  {
    visibleScratch.Clear();
    CollectVisibleEnabledItems(visibleScratch);
    if (visibleScratch.Count == 0)
    {
      return;
    }

    var index = -1;
    for (var i = 0; i < visibleScratch.Count; i += 1)
    {
      if (visibleScratch[i].Key == FocusedKey)
      {
        index = i;
        break;
      }
    }

    var nextIndex = index < 0
      ? (direction > 0 ? 0 : visibleScratch.Count - 1)
      : Math.Clamp(index + direction, 0, visibleScratch.Count - 1);
    var nextNode = visibleScratch[nextIndex];
    visibleScratch.Clear();
    SetFocusedNode(nextNode);
  }

  private void FocusFirst()
  {
    var node = FindFirstVisibleEnabled();
    if (node is not null)
    {
      SetFocusedNode(node);
    }
  }

  private void FocusLast()
  {
    var node = FindLastVisibleEnabled();
    if (node is not null)
    {
      SetFocusedNode(node);
    }
  }

  private void SetFocusedNode(FsusMenuNode nextNode)
  {
    FocusedKey = nextNode.Key;
    var currentVersion = Volatile.Read(ref menuTreeMutationVersion);
    if (syncedTreeVersion == currentVersion && !hasDuplicateKeys)
    {
      if (lastFocusedNode is not null && !ReferenceEquals(lastFocusedNode, nextNode))
      {
        lastFocusedNode.IsFocusedWithinMenu = false;
        lastFocusedNode.Classes.Set("fsus-focused", false);
      }
      if (!nextNode.IsFocusedWithinMenu)
      {
        nextNode.IsFocusedWithinMenu = true;
        nextNode.Classes.Set("fsus-focused", true);
      }
      lastFocusedNode = nextNode;
      return;
    }

    SyncState();
  }

  private void CollectVisibleEnabledItems(List<FsusMenuNode> target)
  {
    var rootItems = items.InnerList;
    for (var i = 0; i < rootItems.Count; i += 1)
    {
      var node = rootItems[i];
      if (node.IsEnabled)
      {
        target.Add(node);
      }

      if (node is FsusSubMenu { IsOpen: true } submenu)
      {
        var children = submenu.InternalItems;
        for (var j = 0; j < children.Count; j += 1)
        {
          var child = children[j];
          if (child.IsEnabled)
          {
            target.Add(child);
          }
        }
      }
    }
  }

  private FsusMenuNode? FindFirstVisibleEnabled()
  {
    var rootItems = items.InnerList;
    for (var i = 0; i < rootItems.Count; i += 1)
    {
      var node = rootItems[i];
      if (node.IsEnabled)
      {
        return node;
      }

      if (node is FsusSubMenu { IsOpen: true } submenu)
      {
        var children = submenu.InternalItems;
        for (var j = 0; j < children.Count; j += 1)
        {
          if (children[j].IsEnabled)
          {
            return children[j];
          }
        }
      }
    }

    return null;
  }

  private FsusMenuNode? FindLastVisibleEnabled()
  {
    var rootItems = items.InnerList;
    for (var i = rootItems.Count - 1; i >= 0; i -= 1)
    {
      var node = rootItems[i];
      if (node is FsusSubMenu { IsOpen: true } submenu)
      {
        var children = submenu.InternalItems;
        for (var j = children.Count - 1; j >= 0; j -= 1)
        {
          if (children[j].IsEnabled)
          {
            return children[j];
          }
        }
      }

      if (node.IsEnabled)
      {
        return node;
      }
    }

    return null;
  }

  private void EnsureNodeIndex()
  {
    var currentVersion = Volatile.Read(ref menuTreeMutationVersion);
    if (nodeByKey is not null && indexedTreeVersion == currentVersion)
    {
      return;
    }

    nodeByKey ??= new Dictionary<string, FsusMenuNode>(items.Count, StringComparer.Ordinal);
    nodeByKey.Clear();
    hasDuplicateKeys = false;
    var rootItems = items.InnerList;
    for (var i = 0; i < rootItems.Count; i += 1)
    {
      IndexNode(rootItems[i]);
    }
    indexedTreeVersion = currentVersion;
  }

  private void IndexNode(FsusMenuNode node)
  {
    if (!nodeByKey!.TryAdd(node.CachedKey, node))
    {
      hasDuplicateKeys = true;
    }

    if (node is FsusSubMenu submenu)
    {
      var children = submenu.InternalItems;
      for (var i = 0; i < children.Count; i += 1)
      {
        IndexNode(children[i]);
      }
    }
    else if (node is FsusMenuItemGroup group)
    {
      var children = group.InternalItems;
      for (var i = 0; i < children.Count; i += 1)
      {
        if (!nodeByKey.TryAdd(children[i].CachedKey, children[i]))
        {
          hasDuplicateKeys = true;
        }
      }
    }
  }

  private FsusMenuNode? FindNode(string key)
  {
    if (items.Count == 0)
    {
      return null;
    }

    EnsureNodeIndex();
    return nodeByKey!.TryGetValue(key, out var found) ? found : null;
  }

  private void SyncMenuSelfState()
  {
    FsusComponentClasses.Ensure(this, "fsus-collapsed", IsCollapsed);
    FsusComponentClasses.Ensure(this, "fsus-open-popup", HasOpenPopupSurface);
    var name = AccessibleName ?? string.Empty;
    if (!string.Equals(lastMenuName, name, StringComparison.Ordinal))
    {
      lastMenuName = name;
      AutomationProperties.SetName(this, name);
    }
    var status = string.IsNullOrWhiteSpace(SelectedKey) ? string.Empty : "selected";
    if (!string.Equals(lastMenuItemStatus, status, StringComparison.Ordinal))
    {
      lastMenuItemStatus = status;
      AutomationProperties.SetItemStatus(this, status);
    }
  }

  private void SyncState()
  {
    SyncMenuSelfState();
    EnsureNodeIndex();
    lastFocusedNode = null;

    var rootItems = items.InnerList;
    for (var i = 0; i < rootItems.Count; i += 1)
    {
      SyncNode(rootItems[i]);
    }
    syncedTreeVersion = indexedTreeVersion;
  }

  private void SyncNode(FsusMenuNode node)
  {
    var key = node.CachedKey;
    var shouldBeSelected = key == SelectedKey || activatedKeys.Contains(key);
    var shouldBeFocused = key == FocusedKey;
    if (shouldBeFocused)
    {
      lastFocusedNode = node;
    }

    var selectedChanged = node.IsSelected != shouldBeSelected;
    var focusedChanged = node.IsFocusedWithinMenu != shouldBeFocused;
    node.IsFocusedWithinMenu = shouldBeFocused;
    if (selectedChanged)
    {
      node.IsSelected = shouldBeSelected;
    }
    else if (focusedChanged)
    {
      node.Classes.Set("fsus-focused", shouldBeFocused);
    }

    if (node is FsusSubMenu submenu)
    {
      var children = submenu.InternalItems;
      for (var i = 0; i < children.Count; i += 1)
      {
        SyncNode(children[i]);
      }
    }
    else if (node is FsusMenuItemGroup group)
    {
      var children = group.InternalItems;
      for (var i = 0; i < children.Count; i += 1)
      {
        SyncNode(children[i]);
      }
    }
  }

  internal sealed class MenuNodeList : IList<FsusMenuNode>
  {
    internal readonly List<FsusMenuNode> InnerList = [];

    public FsusMenuNode this[int index]
    {
      get => InnerList[index];
      set
      {
        InnerList[index] = value;
        NotifyMenuTreeMutated();
      }
    }

    public int Count => InnerList.Count;
    public bool IsReadOnly => false;

    public void Add(FsusMenuNode item)
    {
      InnerList.Add(item);
      NotifyMenuTreeMutated();
    }

    public void Clear()
    {
      InnerList.Clear();
      NotifyMenuTreeMutated();
    }

    public bool Contains(FsusMenuNode item) => InnerList.Contains(item);
    public void CopyTo(FsusMenuNode[] array, int arrayIndex) => InnerList.CopyTo(array, arrayIndex);
    public IEnumerator<FsusMenuNode> GetEnumerator() => InnerList.GetEnumerator();
    public int IndexOf(FsusMenuNode item) => InnerList.IndexOf(item);

    public void Insert(int index, FsusMenuNode item)
    {
      InnerList.Insert(index, item);
      NotifyMenuTreeMutated();
    }

    public bool Remove(FsusMenuNode item)
    {
      var removed = InnerList.Remove(item);
      if (removed)
      {
        NotifyMenuTreeMutated();
      }
      return removed;
    }

    public void RemoveAt(int index)
    {
      InnerList.RemoveAt(index);
      NotifyMenuTreeMutated();
    }

    System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => InnerList.GetEnumerator();
  }
}

public abstract class FsusMenuNode : ContentControl
{
  public static readonly StyledProperty<string> KeyProperty =
    AvaloniaProperty.Register<FsusMenuNode, string>(nameof(Key), string.Empty);

  public static readonly StyledProperty<object?> HeaderProperty =
    AvaloniaProperty.Register<FsusMenuNode, object?>(nameof(Header));

  public static readonly StyledProperty<object?> IconContentProperty =
    AvaloniaProperty.Register<FsusMenuNode, object?>(nameof(IconContent));

  public static readonly StyledProperty<bool> IsSelectedProperty =
    AvaloniaProperty.Register<FsusMenuNode, bool>(nameof(IsSelected));

  protected FsusMenuNode(string className)
  {
    FsusComponentClasses.SetBaseClasses(this, className);
    Focusable = true;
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

  public bool IsSelected
  {
    get => GetValue(IsSelectedProperty);
    set => SetValue(IsSelectedProperty, value);
  }

  internal string CachedKey { get; private set; } = string.Empty;
  internal bool IsFocusedWithinMenu { get; set; }
  private string? lastName;
  private string? lastItemStatus;

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (change.Property == KeyProperty)
    {
      CachedKey = change.GetNewValue<string>() ?? string.Empty;
      FsusMenu.NotifyMenuTreeMutated();
      return;
    }

    if (
      change.Property == HeaderProperty ||
      change.Property == IconContentProperty ||
      change.Property == IsSelectedProperty ||
      change.Property == IsEnabledProperty)
    {
      SyncState();
    }
  }

  internal virtual bool HandlesOwnItemStatus => false;

  internal virtual void SyncState()
  {
    FsusComponentClasses.Ensure(this, "fsus-selected", IsSelected);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
    FsusComponentClasses.Ensure(this, "fsus-focused", IsFocusedWithinMenu);
    FsusComponentClasses.Ensure(this, "fsus-has-icon", IconContent is not null);
    var name = FsusComponentClasses.ResolveName(null, Header);
    if (!string.Equals(lastName, name, StringComparison.Ordinal))
    {
      lastName = name;
      AutomationProperties.SetName(this, name);
    }
    if (!HandlesOwnItemStatus)
    {
      var status = IsSelected ? "selected" : IsEnabled ? "available" : "disabled";
      if (!string.Equals(lastItemStatus, status, StringComparison.Ordinal))
      {
        lastItemStatus = status;
        AutomationProperties.SetItemStatus(this, status);
      }
    }
  }
}

public class FsusMenuItem : FsusMenuNode
{
  public FsusMenuItem() : base("fsus-menu-item")
  {
  }
}

public class FsusSubMenu : FsusMenuNode
{
  public static readonly StyledProperty<bool> IsOpenProperty =
    AvaloniaProperty.Register<FsusSubMenu, bool>(nameof(IsOpen));

  private readonly FsusMenu.MenuNodeList items = new();

  public FsusSubMenu() : base("fsus-sub-menu")
  {
  }

  public IList<FsusMenuNode> Items => items;
  internal List<FsusMenuNode> InternalItems => items.InnerList;

  public bool IsOpen
  {
    get => GetValue(IsOpenProperty);
    set => SetValue(IsOpenProperty, value);
  }

  internal FsusMenuNode? FindNode(string key)
  {
    var list = items.InnerList;
    for (var i = 0; i < list.Count; i += 1)
    {
      var node = list[i];
      if (node.CachedKey == key)
      {
        return node;
      }

      if (node is FsusSubMenu submenu)
      {
        var child = submenu.FindNode(key);
        if (child is not null)
        {
          return child;
        }
      }
    }

    return null;
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (change.Property == IsOpenProperty)
    {
      SyncState();
    }
  }

  private string? lastSubMenuStatus;

  internal override bool HandlesOwnItemStatus => true;

  internal override void SyncState()
  {
    base.SyncState();
    FsusComponentClasses.Ensure(this, "fsus-open", IsOpen);
    var status = IsSelected ? "selected" : IsOpen ? "expanded" : "collapsed";
    if (!string.Equals(lastSubMenuStatus, status, StringComparison.Ordinal))
    {
      lastSubMenuStatus = status;
      AutomationProperties.SetItemStatus(this, status);
    }
  }
}

public class FsusMenuItemGroup : FsusMenuNode
{
  private readonly FsusMenu.MenuNodeList items = new();

  public FsusMenuItemGroup() : base("fsus-menu-item-group")
  {
  }

  public IList<FsusMenuNode> Items => items;
  internal List<FsusMenuNode> InternalItems => items.InnerList;
}
