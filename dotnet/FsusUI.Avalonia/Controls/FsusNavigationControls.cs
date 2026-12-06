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

public sealed class FsusNavigationSelectionChangedEventArgs(string selectedKey) : EventArgs
{
  public string SelectedKey { get; } = selectedKey;
}

public sealed class FsusNavigationActivatedEventArgs(string key) : EventArgs
{
  public string Key { get; } = key;
}

public sealed class FsusTabPaneContextEventArgs(
  string paneKey,
  FsusTabPane pane,
  FsusTreeInteractionSource source) : RoutedEventArgs(FsusTabs.PaneContextRequestedEvent)
{
  public string PaneKey { get; } = paneKey;
  public FsusTabPane Pane { get; } = pane;
  public FsusTreeInteractionSource InteractionSource { get; } = source;
}

public class FsusTabs : TabControl
{
  public static readonly StyledProperty<string?> AccessibleNameProperty =
    AvaloniaProperty.Register<FsusTabs, string?>(nameof(AccessibleName));

  private readonly ObservableCollection<FsusTabPane> panes = [];
  private readonly Dictionary<string, FsusTabPane> paneByKey = new(StringComparer.Ordinal);
  private FsusTabPane? lastSelectedPane;
  private bool paneSelectionCommitPending;
  private bool isSelectingKey;

  public FsusTabs()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-tabs");
    Focusable = true;
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Tab);
    panes.CollectionChanged += OnPanesChanged;
    base.SelectionChanged += OnBaseSelectionChanged;
    ItemsSource = panes;
    SyncAutomation();
  }

  public new event EventHandler<FsusNavigationSelectionChangedEventArgs>? SelectionChanged;

  public static readonly RoutedEvent<FsusTabPaneContextEventArgs> PaneContextRequestedEvent =
    RoutedEvent.Register<FsusTabs, FsusTabPaneContextEventArgs>(
      nameof(PaneContextRequested),
      RoutingStrategies.Bubble);

  public event EventHandler<FsusTabPaneContextEventArgs>? PaneContextRequested
  {
    add => AddHandler(PaneContextRequestedEvent, value);
    remove => RemoveHandler(PaneContextRequestedEvent, value);
  }

  public IList<FsusTabPane> Panes => panes;

  public string SelectedKey { get; private set; } = string.Empty;

  public string FocusedKey { get; private set; } = string.Empty;

  public string? AccessibleName
  {
    get => GetValue(AccessibleNameProperty);
    set => SetValue(AccessibleNameProperty, value);
  }

  private FsusTabPane? FindPaneByKey(string key)
  {
    if (string.IsNullOrEmpty(key))
    {
      return null;
    }
    if (paneByKey.TryGetValue(key, out var cached) && cached.Key == key)
    {
      return cached;
    }
    for (var i = 0; i < panes.Count; i += 1)
    {
      if (panes[i].Key == key)
      {
        paneByKey[key] = panes[i];
        return panes[i];
      }
    }
    return null;
  }

  private void RebuildPaneKeyIndex()
  {
    paneByKey.Clear();
    for (var i = 0; i < panes.Count; i += 1)
    {
      var key = panes[i].Key;
      if (!string.IsNullOrEmpty(key))
      {
        paneByKey.TryAdd(key, panes[i]);
      }
    }
  }

  public void SelectKey(string key)
  {
    var pane = FindPaneByKey(key);
    if (pane is null || !pane.IsEnabled)
    {
      SyncPanes();
      return;
    }

    var previous = lastSelectedPane;
    SelectedKey = pane.Key;
    FocusedKey = pane.Key;
    lastSelectedPane = pane;
    isSelectingKey = true;
    try
    {
      SelectedItem = pane;
    }
    finally
    {
      isSelectingKey = false;
    }
    if (previous is not null && !ReferenceEquals(previous, pane))
    {
      previous.IsSelected = false;
      previous.SyncState();
    }
    pane.IsSelected = true;
    pane.SyncState();
    SyncAutomation();
    SelectionChanged?.Invoke(this, new FsusNavigationSelectionChangedEventArgs(pane.Key));
  }

  protected void HandleKey(Key key)
  {
    if (panes.Count == 0)
    {
      return;
    }

    var current = FindPaneByKey(FocusedKey);
    var currentIndex = Math.Max(0, current is null ? -1 : panes.IndexOf(current));
    var next = key switch
    {
      Key.Right => FindEnabledFrom(currentIndex + 1, 1),
      Key.Left => FindEnabledFrom(currentIndex - 1, -1),
      Key.Home => FindEnabledFrom(0, 1),
      Key.End => FindEnabledFrom(panes.Count - 1, -1),
      _ => null,
    };

    if (next is not null)
    {
      SelectKey(next.Key);
    }
  }

  public bool RequestPaneContext(string key, FsusTreeInteractionSource source)
  {
    var pane = FindPaneByKey(key);
    if (pane is null || !pane.IsEnabled)
    {
      return false;
    }

    FocusedKey = pane.Key;
    RaiseEvent(new FsusTabPaneContextEventArgs(pane.Key, pane, source));
    return true;
  }

  protected override void OnKeyDown(KeyEventArgs e)
  {
    base.OnKeyDown(e);
    if (e.Handled || panes.Count == 0)
    {
      return;
    }

    var contextRequested = e.Key switch
    {
      Key.F10 when e.KeyModifiers.HasFlag(KeyModifiers.Shift) => true,
      Key.Apps => true,
      _ => false,
    };

    if (contextRequested && RequestPaneContext(FocusedKey, FsusTreeInteractionSource.Keyboard))
    {
      e.Handled = true;
    }
  }

  private void OnBaseSelectionChanged(
    object? sender,
    global::Avalonia.Controls.SelectionChangedEventArgs e)
  {
    if (isSelectingKey)
    {
      return;
    }
    if (SelectedItem is not FsusTabPane pane || !pane.IsEnabled)
    {
      return;
    }

    if (pane.Key == SelectedKey)
    {
      SyncPanes();
      return;
    }

    var previous = lastSelectedPane;
    SelectedKey = pane.Key;
    FocusedKey = pane.Key;
    lastSelectedPane = pane;
    if (previous is not null && !ReferenceEquals(previous, pane))
    {
      previous.IsSelected = false;
      previous.SyncState();
    }
    pane.IsSelected = true;
    pane.SyncState();
    SyncAutomation();
    SelectionChanged?.Invoke(
      this,
      new FsusNavigationSelectionChangedEventArgs(pane.Key));
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (change.Property == AccessibleNameProperty)
    {
      SyncAutomation();
    }
  }

  private FsusTabPane? FindEnabledFrom(int startIndex, int direction)
  {
    for (var index = startIndex; index >= 0 && index < panes.Count; index += direction)
    {
      if (panes[index].IsEnabled)
      {
        return panes[index];
      }
    }

    return null;
  }

  private void OnPanesChanged(object? sender, NotifyCollectionChangedEventArgs e)
  {
    if (e.Action == NotifyCollectionChangedAction.Add && e.NewItems is not null)
    {
      for (var i = 0; i < e.NewItems.Count; i += 1)
      {
        if (e.NewItems[i] is FsusTabPane added && !string.IsNullOrEmpty(added.Key))
        {
          paneByKey.TryAdd(added.Key, added);
        }
      }
    }
    else
    {
      RebuildPaneKeyIndex();
    }

    FsusTabPane? selectedPane = FindPaneByKey(SelectedKey);
    if (selectedPane is null || !selectedPane.IsEnabled)
    {
      var firstEnabled = FindEnabledFrom(0, 1);
      if (firstEnabled is null)
      {
        SelectedKey = string.Empty;
        FocusedKey = string.Empty;
        selectedPane = null;
      }
      else
      {
        SelectedKey = firstEnabled.Key;
        selectedPane = firstEnabled;
      }
    }
    lastSelectedPane = selectedPane;

    if (selectedPane is not null)
    {
      var focusedPane = FindPaneByKey(FocusedKey);
      if (focusedPane is null || !focusedPane.IsEnabled)
      {
        FocusedKey = SelectedKey;
      }
    }

    // Normalize incoming selection before realization can replace the active pane.
    // Existing containers must still wait for ItemsSource to process the change.
    if (e.NewItems is not null &&
        e.Action is NotifyCollectionChangedAction.Add or NotifyCollectionChangedAction.Replace)
    {
      for (var i = 0; i < e.NewItems.Count; i += 1)
      {
        if (e.NewItems[i] is FsusTabPane pane && !ReferenceEquals(pane, selectedPane) && pane.IsSelected)
        {
          pane.IsSelected = false;
        }
      }
    }

    // ItemsSource has not processed this notification yet. IsSelected can reenter
    // its selection model, so commit pane state with SelectedItem below.
    SyncAutomation();
    SchedulePaneSelectionCommit();
  }

  private void SchedulePaneSelectionCommit()
  {
    if (paneSelectionCommitPending)
    {
      return;
    }

    paneSelectionCommitPending = true;
    Dispatcher.UIThread.Post(() =>
    {
      paneSelectionCommitPending = false;
      var selectedPane = FindPaneByKey(SelectedKey);
      if (selectedPane is not null && !selectedPane.IsEnabled)
      {
        selectedPane = null;
      }
      lastSelectedPane = selectedPane;
      if (!ReferenceEquals(SelectedItem, selectedPane))
      {
        SelectedItem = selectedPane;
      }
      for (var i = 0; i < panes.Count; i += 1)
      {
        var pane = panes[i];
        var shouldSelect = ReferenceEquals(pane, selectedPane);
        if (pane.IsSelected != shouldSelect)
        {
          pane.IsSelected = shouldSelect;
        }
      }
    });
  }

  private void SyncPanes()
  {
    for (var i = 0; i < panes.Count; i += 1)
    {
      var pane = panes[i];
      var shouldSelect = pane.Key == SelectedKey;
      if (pane.IsSelected != shouldSelect)
      {
        pane.IsSelected = shouldSelect;
      }
      pane.SyncState();
    }

    SyncAutomation();
  }

  private void SyncAutomation()
  {
    AutomationProperties.SetName(this, AccessibleName ?? string.Empty);
    AutomationProperties.SetItemStatus(this, string.IsNullOrWhiteSpace(SelectedKey) ? string.Empty : "selected");
  }
}

public class FsusTabPane : TabItem
{
  public static readonly StyledProperty<string> KeyProperty =
    AvaloniaProperty.Register<FsusTabPane, string>(nameof(Key), string.Empty);

  public FsusTabPane()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-tab-pane");
    Focusable = true;
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Tab);
    if (GetType() == typeof(FsusTabPane))
    {
      SyncState();
    }
  }

  public string Key
  {
    get => GetValue(KeyProperty);
    set => SetValue(KeyProperty, value);
  }

  protected override void OnPointerPressed(PointerPressedEventArgs e)
  {
    base.OnPointerPressed(e);
    if (string.IsNullOrEmpty(Key) ||
      !e.GetCurrentPoint(this).Properties.IsRightButtonPressed)
    {
      return;
    }

    var owner = FindOwningTabs(this);
    if (owner is null || !owner.RequestPaneContext(Key, FsusTreeInteractionSource.Pointer))
    {
      return;
    }

    e.Handled = true;
  }

  private static FsusTabs? FindOwningTabs(Visual visual)
  {
    var parent = visual.GetVisualParent();
    while (parent is not null)
    {
      if (parent is FsusTabs tabs)
      {
        return tabs;
      }

      parent = parent.GetVisualParent();
    }

    return null;
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (
      change.Property == HeaderProperty ||
      change.Property == IsEnabledProperty ||
      change.Property == IsSelectedProperty)
    {
      SyncState();
    }
  }

  internal virtual void SyncState()
  {
    FsusComponentClasses.Ensure(this, "fsus-selected", IsSelected);
    FsusComponentClasses.Ensure(this, "fsus-disabled", !IsEnabled);
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(null, Header));
    AutomationProperties.SetItemStatus(
      this,
      IsSelected ? "selected" : IsEnabled ? "available" : "disabled");
  }
}
