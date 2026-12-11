using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Threading;
using Avalonia.VisualTree;
using FsusUI.Avalonia.Overlay;
using System.Collections.ObjectModel;
using System.Globalization;

namespace FsusUI.Avalonia.Controls;

public partial class FsusCommandPalette
{
  private void BuildVisualTree()
  {
    layout.RowDefinitions.Add(new RowDefinition(GridLength.Auto));
    layout.RowDefinitions.Add(new RowDefinition(GridLength.Auto));
    layout.RowDefinitions.Add(new RowDefinition(GridLength.Star));
    layout.RowDefinitions.Add(new RowDefinition(GridLength.Auto));
    layout.RowSpacing = FsusTokens.Space2Thickness.Top;

    searchInput.Classes.Add("fsus-command-palette-search");
    searchInput.ValueChanged += (_, args) =>
    {
      if (syncingQuery)
      {
        return;
      }

      SetCurrentValue(QueryProperty, args.NewValue ?? string.Empty);
    };
    searchFrame.Classes.Add("fsus-command-palette-search-frame");
    searchFrame.Child = searchInput;

    navigationRow.ColumnDefinitions.Add(new ColumnDefinition(GridLength.Auto));
    navigationRow.ColumnDefinitions.Add(new ColumnDefinition(GridLength.Star));
    navigationRow.ColumnSpacing = FsusTokens.Space2Thickness.Left;
    backButton.Classes.Add("fsus-command-palette-back");
    backButton.Click += (_, _) => _ = NavigateBackAsync();
    pathText.Classes.Add("fsus-command-palette-path");
    pathText.VerticalAlignment = VerticalAlignment.Center;
    pathText.TextTrimming = TextTrimming.CharacterEllipsis;
    Grid.SetColumn(backButton, 0);
    Grid.SetColumn(pathText, 1);
    navigationRow.Children.Add(backButton);
    navigationRow.Children.Add(pathText);

    resultsList.Classes.Add("fsus-command-palette-results");
    resultsList.FixedItemSize = FsusTokens.DensityMenuItemYDouble;
    resultsList.ViewportSize = Math.Max(
      FsusTokens.DensityMenuItemYDouble,
      OverlaySize.Height - 140);
    resultsList.Overscan = 2;
    resultsList.AccessibleName = ResultsAccessibleName;
    resultsList.ItemKeyProvider = GetResolvedEntryKey;
    resultsList.ItemProvider = BuildResultRow;
    resultsList.RecyclingItemProvider = BindOrBuildResultRow;
    resultsList.ContainerPrepared = SyncResultContainer;
    resultsList.ContainerRecycled = OnResultContainerRecycled;

    statusText.Classes.Add("fsus-command-palette-status");
    statusText.TextWrapping = TextWrapping.Wrap;
    AutomationProperties.SetLiveSetting(statusText, AutomationLiveSetting.Polite);
    AutomationProperties.SetAccessibilityView(statusText, AccessibilityView.Control);

    Grid.SetRow(searchFrame, 0);
    Grid.SetRow(navigationRow, 1);
    Grid.SetRow(resultsList, 2);
    Grid.SetRow(statusText, 3);
    layout.Children.Add(searchFrame);
    layout.Children.Add(navigationRow);
    layout.Children.Add(resultsList);
    layout.Children.Add(statusText);
    Content = layout;

    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Pane);
    AutomationProperties.SetAccessibilityView(this, AccessibilityView.Control);
  }

  private const int MaxPooledResultRows = 32;
  private readonly List<ResolvedEntry> entriesScratch = [];
  private readonly Stack<Grid> recycledRowPool = [];
  private readonly HashSet<FsusPlatformCommand> subscribedCommandSet = [];
  private readonly Dictionary<int, ContainerSyncCache> containerSyncCaches = [];
  private TaskCompletionSource? searchSettledSource;
  private bool commandRefreshQueued;
  private int lastActiveStateIdx = -1;
  private bool lastEmptyState;
  private bool lastNestedState;
  private bool stateClassFlagsInitialized;
  private string? lastStatusText;
  private string? lastItemStatus;
  private string? lastAccessibleName;

  private sealed class ResultRowSlots(
    Grid root,
    FsusIcon icon,
    StackPanel copy,
    TextBlock label,
    TextBlock meta,
    TextBlock shortcut,
    TextBlock nested)
  {
    public Grid Root { get; } = root;
    public FsusIcon Icon { get; } = icon;
    public StackPanel Copy { get; } = copy;
    public TextBlock Label { get; } = label;
    public TextBlock Meta { get; } = meta;
    public TextBlock Shortcut { get; } = shortcut;
    public TextBlock Nested { get; } = nested;
    public bool HasMeta;
  }

  private sealed class ContainerSyncCache
  {
    public bool BaseClassApplied;
    public bool Selected;
    public bool Disabled;
    public bool Subcommand;
    public bool Initialized;
    public string? Name;
    public string? HelpText;
    public string? ItemStatus;
    public int PositionInSet = -1;
    public int SizeOfSet = -1;
  }

  private string GetResolvedEntryKey(int index) =>
    resolvedEntries[index].Result.CommandId;

  private void SignalSearchSettled()
  {
    var source = Interlocked.Exchange(ref searchSettledSource, null);
    source?.TrySetResult();
  }

  private async ValueTask AwaitCurrentSearchAsync()
  {
    while (IsOpen && State == FsusCommandPaletteState.Searching)
    {
      var tcs = searchSettledSource;
      if (tcs is null)
      {
        var created = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        tcs = Interlocked.CompareExchange(ref searchSettledSource, created, null) ?? created;
        if (!IsOpen || State != FsusCommandPaletteState.Searching)
        {
          SignalSearchSettled();
          break;
        }
      }
      await tcs.Task;
    }
  }

  private static async ValueTask<T> OnUiThreadAsync<T>(Func<ValueTask<T>> action)
  {
    if (!ShouldInvokeOnDispatcher())
    {
      return await action();
    }

    var completion = new TaskCompletionSource<T>(
      TaskCreationOptions.RunContinuationsAsynchronously);
    Dispatcher.UIThread.Post(async () =>
    {
      try
      {
        completion.SetResult(await action());
      }
      catch (Exception exception)
      {
        completion.SetException(exception);
      }
    });
    return await completion.Task;
  }

  private static async ValueTask OnUiThreadAsync(Action action)
  {
    if (!ShouldInvokeOnDispatcher())
    {
      action();
      return;
    }

    await Dispatcher.UIThread.InvokeAsync(action);
  }

  private static bool ShouldInvokeOnDispatcher() =>
    Application.Current?.ApplicationLifetime is not null &&
    !Dispatcher.UIThread.CheckAccess();

  private void ResolveLocalEntries(string query, List<ResolvedEntry> target)
  {
    var nodes = navigationPath.Count == 0
      ? CommandTree ?? []
      : navigationPath[^1].Items;
    var hasQuery = !string.IsNullOrWhiteSpace(query);

    foreach (var node in nodes)
    {
      if (
        node.IsSeparator ||
        node.IsRecentGroup ||
        node.Command?.IsEffectivelyVisible == false)
      {
        continue;
      }

      var preMatched = false;
      if (hasQuery && node.Command is { } cmd && !string.IsNullOrWhiteSpace(cmd.Id))
      {
        var desc = cmd.Description ?? node.AccessibleDescription;
        if (
          !cmd.Id.Contains(query, StringComparison.OrdinalIgnoreCase) &&
          !cmd.Label.Contains(query, StringComparison.OrdinalIgnoreCase) &&
          desc?.Contains(query, StringComparison.OrdinalIgnoreCase) != true &&
          cmd.Category?.Contains(query, StringComparison.OrdinalIgnoreCase) != true)
        {
          continue;
        }
        preMatched = true;
      }

      var entry = ResolveNode(node);
      if (entry.Command is null && !entry.Result.HasChildren)
      {
        continue;
      }
      if (!hasQuery ||
        (preMatched && ReferenceEquals(entry.Result.Label, entry.Command?.Label)) ||
        Matches(entry.Result, query))
      {
        target.Add(entry);
      }
    }
  }

  private ResolvedEntry ResolveNode(FsusNativeMenuItemModel node)
  {
    var command = node.Command;
    var label = ResolveHeader(node);
    var id = command?.Id;
    if (string.IsNullOrWhiteSpace(id))
    {
      if (!string.IsNullOrWhiteSpace(node.Id))
      {
        id = node.Id;
      }
      else if (navigationPath.Count == 0)
      {
        id = $"group:{label}";
      }
      else
      {
        var sb = new System.Text.StringBuilder("group:");
        for (var i = 0; i < navigationPath.Count; i += 1)
        {
          _ = sb.Append(ResolveHeader(navigationPath[i])).Append('/');
        }
        _ = sb.Append(label);
        id = sb.ToString();
      }
    }

    var hasChildren = false;
    var childItems = node.Items;
    for (var i = 0; i < childItems.Count; i += 1)
    {
      var child = childItems[i];
      if (!child.IsSeparator && !child.IsRecentGroup && child.Command?.IsEffectivelyVisible != false)
      {
        hasChildren = true;
        break;
      }
    }

    var enabled = command?.IsEffectivelyEnabled ?? hasChildren;
    return new ResolvedEntry(
      node,
      command,
      new FsusCommandPaletteResult(
        id,
        label,
        command?.Description ?? node.AccessibleDescription,
        command?.Category,
        command?.IconKey,
        command?.Gesture?.ToDisplayText(ShortcutPlatform) ?? string.Empty,
        enabled,
        hasChildren));
  }

  private ResolvedEntry ResolveProviderEntry(FsusPlatformCommand command)
  {
    var node = FsusNativeMenuItemModel.Action(command);
    return new ResolvedEntry(
      node,
      command,
      new FsusCommandPaletteResult(
        command.Id,
        command.Label,
        command.Description,
        command.Category,
        command.IconKey,
        command.Gesture?.ToDisplayText(ShortcutPlatform) ?? string.Empty,
        command.IsEffectivelyEnabled,
        false));
  }

  private static bool Matches(FsusPlatformCommand command, string query) =>
    string.IsNullOrWhiteSpace(query) ||
    command.Id.Contains(query, StringComparison.OrdinalIgnoreCase) ||
    command.Label.Contains(query, StringComparison.OrdinalIgnoreCase) ||
    command.Description?.Contains(query, StringComparison.OrdinalIgnoreCase) == true ||
    command.Category?.Contains(query, StringComparison.OrdinalIgnoreCase) == true;

  private static bool Matches(FsusCommandPaletteResult result, string query) =>
    string.IsNullOrWhiteSpace(query) ||
    result.CommandId.Contains(query, StringComparison.OrdinalIgnoreCase) ||
    result.Label.Contains(query, StringComparison.OrdinalIgnoreCase) ||
    result.Description?.Contains(query, StringComparison.OrdinalIgnoreCase) == true ||
    result.Category?.Contains(query, StringComparison.OrdinalIgnoreCase) == true;

  private void ApplyResults(IReadOnlyList<ResolvedEntry> entries)
  {
    var selectedId = SelectedCommandId;
    resolvedEntries.Clear();
    if (resolvedEntries.Capacity < entries.Count)
    {
      resolvedEntries.Capacity = entries.Count;
    }
    for (var i = 0; i < entries.Count; i += 1)
    {
      resolvedEntries.Add(entries[i]);
    }

    var preservedIndex = -1;
    if (!string.IsNullOrWhiteSpace(selectedId))
    {
      for (var i = 0; i < resolvedEntries.Count; i += 1)
      {
        var result = resolvedEntries[i].Result;
        if (result.IsEnabled && result.CommandId == selectedId)
        {
          preservedIndex = i;
          break;
        }
      }
    }

    if (preservedIndex >= 0)
    {
      SelectedIndex = preservedIndex;
    }
    else if (InitialSelection == FsusCommandPaletteInitialSelection.FirstEnabled)
    {
      var firstEnabled = -1;
      for (var i = 0; i < resolvedEntries.Count; i += 1)
      {
        if (resolvedEntries[i].Result.IsEnabled)
        {
          firstEnabled = i;
          break;
        }
      }
      SelectedIndex = firstEnabled;
    }
    else
    {
      SelectedIndex = -1;
    }

    resultsList.ItemCount = resolvedEntries.Count;
    resultsList.EmptyText = EmptyText;
    resultsList.RefreshWindow();
    EnsureResultCommandSubscriptions();
    ScrollSelectedIntoView();
    SyncState();
  }

  private void OnResultContainerRecycled(FsusVirtualListItemContainer container)
  {
    if (container.Content is Grid grid &&
      grid.Tag is ResultRowSlots &&
      recycledRowPool.Count < MaxPooledResultRows)
    {
      recycledRowPool.Push(grid);
    }
  }

  private object BindOrBuildResultRow(int index, object? existingContent)
  {
    if (existingContent is Grid existingGrid && existingGrid.Tag is ResultRowSlots slots)
    {
      UpdateResultRowSlots(slots, resolvedEntries[index].Result);
      return existingGrid;
    }

    if (recycledRowPool.TryPop(out var pooledGrid) && pooledGrid.Tag is ResultRowSlots pooledSlots)
    {
      UpdateResultRowSlots(pooledSlots, resolvedEntries[index].Result);
      return pooledGrid;
    }

    return BuildResultRow(index);
  }

  private static void UpdateResultRowSlots(ResultRowSlots slots, FsusCommandPaletteResult result)
  {
    if (!string.Equals(slots.Icon.IconKey, result.IconKey, StringComparison.Ordinal))
    {
      slots.Icon.IconKey = result.IconKey;
    }
    var iconVisible = !string.IsNullOrWhiteSpace(result.IconKey);
    if (slots.Icon.IsVisible != iconVisible) slots.Icon.IsVisible = iconVisible;

    if (!string.Equals(slots.Label.Text, result.Label, StringComparison.Ordinal))
    {
      slots.Label.Text = result.Label;
    }

    var metadata = FormatResultMetadata(result.Category, result.Description);
    var hasMeta = metadata.Length > 0;
    if (hasMeta)
    {
      if (!string.Equals(slots.Meta.Text, metadata, StringComparison.Ordinal))
      {
        slots.Meta.Text = metadata;
      }
      if (!slots.HasMeta)
      {
        slots.Copy.Children.Add(slots.Meta);
        slots.HasMeta = true;
      }
    }
    else if (slots.HasMeta)
    {
      slots.Copy.Children.Remove(slots.Meta);
      slots.HasMeta = false;
    }

    if (!string.Equals(slots.Shortcut.Text, result.DisplayShortcut, StringComparison.Ordinal))
    {
      slots.Shortcut.Text = result.DisplayShortcut;
    }
    var shortcutVisible = !string.IsNullOrWhiteSpace(result.DisplayShortcut);
    if (slots.Shortcut.IsVisible != shortcutVisible) slots.Shortcut.IsVisible = shortcutVisible;

    if (slots.Nested.IsVisible != result.HasChildren) slots.Nested.IsVisible = result.HasChildren;
  }

  private Control BuildResultRow(int index)
  {
    var result = resolvedEntries[index].Result;
    var row = new Grid
    {
      ColumnSpacing = FsusTokens.Space2Thickness.Left,
      VerticalAlignment = VerticalAlignment.Center,
    };
    row.Classes.Add("fsus-command-palette-result-content");
    AutomationProperties.SetAccessibilityView(row, AccessibilityView.Raw);
    row.ColumnDefinitions.Add(new ColumnDefinition(GridLength.Auto));
    row.ColumnDefinitions.Add(new ColumnDefinition(GridLength.Star));
    row.ColumnDefinitions.Add(new ColumnDefinition(GridLength.Auto));
    row.ColumnDefinitions.Add(new ColumnDefinition(GridLength.Auto));

    var icon = new FsusIcon
    {
      IconKey = result.IconKey,
      IsDecorative = true,
      IsVisible = !string.IsNullOrWhiteSpace(result.IconKey),
      VerticalAlignment = VerticalAlignment.Center,
    };

    var copy = new StackPanel
    {
      Spacing = FsusTokens.Space1Thickness.Top,
      VerticalAlignment = VerticalAlignment.Center,
    };
    var label = new TextBlock
    {
      Text = result.Label,
      TextTrimming = TextTrimming.CharacterEllipsis,
    };
    label.Classes.Add("fsus-command-palette-result-label");
    copy.Children.Add(label);
    var metadata = FormatResultMetadata(result.Category, result.Description);
    var meta = new TextBlock
    {
      Text = metadata,
      TextTrimming = TextTrimming.CharacterEllipsis,
    };
    meta.Classes.Add("fsus-command-palette-result-meta");
    var hasMeta = metadata.Length > 0;
    if (hasMeta)
    {
      copy.Children.Add(meta);
    }

    var shortcut = new TextBlock
    {
      Text = result.DisplayShortcut,
      IsVisible = !string.IsNullOrWhiteSpace(result.DisplayShortcut),
      VerticalAlignment = VerticalAlignment.Center,
    };
    shortcut.Classes.Add("fsus-command-palette-result-shortcut");
    var nested = new TextBlock
    {
      Text = "›",
      IsVisible = result.HasChildren,
      VerticalAlignment = VerticalAlignment.Center,
    };
    nested.Classes.Add("fsus-command-palette-result-nested");

    Grid.SetColumn(icon, 0);
    Grid.SetColumn(copy, 1);
    Grid.SetColumn(shortcut, 2);
    Grid.SetColumn(nested, 3);
    row.Children.Add(icon);
    row.Children.Add(copy);
    row.Children.Add(shortcut);
    row.Children.Add(nested);
    row.Tag = new ResultRowSlots(row, icon, copy, label, meta, shortcut, nested) { HasMeta = hasMeta };
    return row;
  }

  private void MoveSelection(int direction)
  {
    if (resolvedEntries.Count == 0 || State == FsusCommandPaletteState.Executing)
    {
      return;
    }

    var previousIndex = SelectedIndex;
    var index = previousIndex;
    for (var attempt = 0; attempt < resolvedEntries.Count; attempt++)
    {
      index = (index + direction + resolvedEntries.Count) % resolvedEntries.Count;
      if (resolvedEntries[index].Result.IsEnabled)
      {
        SelectedIndex = index;
        SyncSelectionDelta(previousIndex, index);
        return;
      }
    }
  }

  private void SyncSelectionDelta(int previousIndex, int currentIndex)
  {
    ScrollSelectedIntoView();
    foreach (var container in resultsList.RealizedContainers)
    {
      var idx = container.Index;
      if (idx == previousIndex || idx == currentIndex)
      {
        SyncResultContainer(container, idx);
      }
    }

    SyncState();
  }

  private void SyncSelection()
  {
    ScrollSelectedIntoView();
    foreach (var container in resultsList.RealizedContainers)
    {
      SyncResultContainer(container, container.Index);
    }

    SyncState();
  }

  private static string FormatResultMetadata(string? category, string? description)
  {
    var hasCat = !string.IsNullOrWhiteSpace(category);
    var hasDesc = !string.IsNullOrWhiteSpace(description);
    if (hasCat && hasDesc)
    {
      return $"{category} · {description}";
    }
    return hasCat ? category! : hasDesc ? description! : string.Empty;
  }

  private static string FormatResultHelpText(string? category, string? description, string? shortcut)
  {
    var hasCat = !string.IsNullOrWhiteSpace(category);
    var hasDesc = !string.IsNullOrWhiteSpace(description);
    var hasShort = !string.IsNullOrWhiteSpace(shortcut);
    return (hasCat, hasDesc, hasShort) switch
    {
      (false, false, false) => string.Empty,
      (true, false, false) => category!,
      (false, true, false) => description!,
      (false, false, true) => shortcut!,
      (true, true, false) => $"{category}, {description}",
      (true, false, true) => $"{category}, {shortcut}",
      (false, true, true) => $"{description}, {shortcut}",
      (true, true, true) => $"{category}, {description}, {shortcut}",
    };
  }

  private void SyncResultContainer(
    FsusVirtualListItemContainer container,
    int index)
  {
    if (index < 0 || index >= resolvedEntries.Count)
    {
      return;
    }

    if (!containerSyncCaches.TryGetValue(container.ContainerId, out var cache))
    {
      cache = new ContainerSyncCache();
      containerSyncCaches[container.ContainerId] = cache;
    }

    var result = resolvedEntries[index].Result;
    var selected = index == SelectedIndex;
    var disabled = !result.IsEnabled;
    var hasChildren = result.HasChildren;
    if (!cache.BaseClassApplied)
    {
      cache.BaseClassApplied = true;
      FsusComponentClasses.Ensure(container, "fsus-command-palette-result", true);
    }
    if (!cache.Initialized || cache.Selected != selected)
    {
      cache.Selected = selected;
      FsusComponentClasses.Ensure(container, "fsus-selected", selected);
    }
    if (!cache.Initialized || cache.Disabled != disabled)
    {
      cache.Disabled = disabled;
      FsusComponentClasses.Ensure(container, "fsus-disabled", disabled);
    }
    if (!cache.Initialized || cache.Subcommand != hasChildren)
    {
      cache.Subcommand = hasChildren;
      FsusComponentClasses.Ensure(container, "fsus-subcommand", hasChildren);
    }
    if (!cache.Initialized || !string.Equals(cache.Name, result.Label, StringComparison.Ordinal))
    {
      cache.Name = result.Label;
      AutomationProperties.SetName(container, result.Label);
    }
    var helpText = FormatResultHelpText(result.Category, result.Description, result.DisplayShortcut);
    if (!cache.Initialized || !string.Equals(cache.HelpText, helpText, StringComparison.Ordinal))
    {
      cache.HelpText = helpText;
      AutomationProperties.SetHelpText(container, helpText);
    }
    var itemStatus = selected
      ? result.IsEnabled ? "selected" : "selected, disabled"
      : result.IsEnabled ? "available" : "disabled";
    if (!cache.Initialized || !string.Equals(cache.ItemStatus, itemStatus, StringComparison.Ordinal))
    {
      cache.ItemStatus = itemStatus;
      AutomationProperties.SetItemStatus(container, itemStatus);
    }
    var pos = index + 1;
    if (!cache.Initialized || cache.PositionInSet != pos)
    {
      cache.PositionInSet = pos;
      AutomationProperties.SetPositionInSet(container, pos);
    }
    var count = resolvedEntries.Count;
    if (!cache.Initialized || cache.SizeOfSet != count)
    {
      cache.SizeOfSet = count;
      AutomationProperties.SetSizeOfSet(container, count);
    }
    cache.Initialized = true;
  }

  private void ScrollSelectedIntoView()
  {
    if (SelectedIndex < 0 || resultsList.ItemCount == 0)
    {
      return;
    }

    var itemSize = Math.Max(1d, resultsList.FixedItemSize);
    var itemTop = SelectedIndex * itemSize;
    var itemBottom = itemTop + itemSize;
    if (itemTop < resultsList.ScrollOffset)
    {
      resultsList.ScrollToOffset(itemTop);
    }
    else if (itemBottom > resultsList.ScrollOffset + resultsList.ViewportSize)
    {
      resultsList.ScrollToOffset(itemBottom - resultsList.ViewportSize);
    }
  }

  private bool commandTreeSubscribed;

  private void SubscribeCommandTree()
  {
    if (commandTreeSubscribed)
    {
      return;
    }
    commandTreeSubscribed = true;
    var roots = CommandTree;
    if (roots is null)
    {
      return;
    }
    SubscribeMenuNodes(roots);
  }

  private void SubscribeMenuNodes(IEnumerable<FsusNativeMenuItemModel> nodes)
  {
    foreach (var node in nodes)
    {
      if (node.Command is { } command && subscribedCommandSet.Add(command))
      {
        command.StateChanged += OnCommandStateChanged;
        subscribedCommands.Add(command);
      }
      if (node.Items.Count > 0)
      {
        SubscribeMenuNodes(node.Items);
      }
    }
  }

  private void EnsureResultCommandSubscriptions()
  {
    if (!commandTreeSubscribed)
    {
      SubscribeCommandTree();
    }
    for (var i = 0; i < resolvedEntries.Count; i += 1)
    {
      var command = resolvedEntries[i].Command;
      if (command is not null && subscribedCommandSet.Add(command))
      {
        command.StateChanged += OnCommandStateChanged;
        subscribedCommands.Add(command);
      }
    }
  }

  private void DetachCommandSubscriptions()
  {
    for (var i = 0; i < subscribedCommands.Count; i += 1)
    {
      subscribedCommands[i].StateChanged -= OnCommandStateChanged;
    }
    subscribedCommands.Clear();
    subscribedCommandSet.Clear();
    commandTreeSubscribed = false;
  }

  private void OnCommandStateChanged(object? sender, EventArgs e)
  {
    if (!IsOpen || State == FsusCommandPaletteState.Executing)
    {
      return;
    }

    if (Application.Current?.ApplicationLifetime is null)
    {
      _ = RefreshAsync();
      return;
    }

    if (commandRefreshQueued)
    {
      return;
    }
    commandRefreshQueued = true;
    Dispatcher.UIThread.Post(
      () =>
      {
        commandRefreshQueued = false;
        if (IsOpen && State != FsusCommandPaletteState.Executing)
        {
          _ = RefreshAsync();
        }
      },
      DispatcherPriority.Input);
  }

  private static readonly string[] PaletteStateClasses =
  [
    "fsus-closed",
    "fsus-ready",
    "fsus-searching",
    "fsus-executing",
    "fsus-failed",
  ];

  private void SetState(FsusCommandPaletteState state)
  {
    State = state;
    if (state != FsusCommandPaletteState.Searching)
    {
      SignalSearchSettled();
    }
    searchInput.IsEnabled = state != FsusCommandPaletteState.Executing;
    SyncState();
  }

  private void SyncLabels()
  {
    searchInput.AccessibleName = SearchAccessibleName;
    searchInput.PlaceholderText = SearchPlaceholder;
    backButton.Content = BackLabel;
    AutomationProperties.SetName(backButton, BackLabel);
    resultsList.EmptyText = EmptyText;
    resultsList.AccessibleName = ResultsAccessibleName;
  }

  private void SyncState()
  {
    var activeIdx = State switch
    {
      FsusCommandPaletteState.Ready => 1,
      FsusCommandPaletteState.Searching => 2,
      FsusCommandPaletteState.Executing => 3,
      FsusCommandPaletteState.Failed => 4,
      _ => 0,
    };
    if (lastActiveStateIdx != activeIdx)
    {
      var activeClass = PaletteStateClasses[activeIdx];
      for (var i = 0; i < PaletteStateClasses.Length; i += 1)
      {
        if (i != activeIdx)
        {
          FsusComponentClasses.Ensure(this, PaletteStateClasses[i], false);
        }
      }
      FsusComponentClasses.Ensure(this, activeClass, true);
      lastActiveStateIdx = activeIdx;
    }
    var isEmpty = resolvedEntries.Count == 0;
    if (!stateClassFlagsInitialized || lastEmptyState != isEmpty)
    {
      lastEmptyState = isEmpty;
      FsusComponentClasses.Ensure(this, "fsus-empty", isEmpty);
    }
    var isNested = navigationPath.Count > 0;
    if (!stateClassFlagsInitialized || lastNestedState != isNested)
    {
      lastNestedState = isNested;
      FsusComponentClasses.Ensure(this, "fsus-nested", isNested);
    }
    stateClassFlagsInitialized = true;

    if (navigationRow.IsVisible != isNested) navigationRow.IsVisible = isNested;
    if (backButton.IsVisible != isNested) backButton.IsVisible = isNested;
    var nextPathText = string.Empty;
    if (isNested)
    {
      if (navigationPath.Count == 1)
      {
        nextPathText = ResolveHeader(navigationPath[0]);
      }
      else
      {
        var sb = new System.Text.StringBuilder();
        for (var i = 0; i < navigationPath.Count; i += 1)
        {
          if (i > 0) _ = sb.Append(" / ");
          _ = sb.Append(ResolveHeader(navigationPath[i]));
        }
        nextPathText = sb.ToString();
      }
    }
    if (!string.Equals(pathText.Text, nextPathText, StringComparison.Ordinal))
    {
      pathText.Text = nextPathText;
    }

    var nextStatusText = State switch
    {
      FsusCommandPaletteState.Searching => SearchingText,
      FsusCommandPaletteState.Executing => BusyText,
      FsusCommandPaletteState.Failed => string.IsNullOrWhiteSpace(FailureMessage)
        ? FailureText
        : $"{FailureText}: {FailureMessage}",
      _ when resolvedEntries.Count == 0 => EmptyText,
      _ => $"{resolvedEntries.Count.ToString(CultureInfo.InvariantCulture)} commands",
    };
    if (!string.Equals(lastStatusText, nextStatusText, StringComparison.Ordinal))
    {
      lastStatusText = nextStatusText;
      statusText.Text = nextStatusText;
    }
    var stateLower = State switch
    {
      FsusCommandPaletteState.Ready => "ready",
      FsusCommandPaletteState.Searching => "searching",
      FsusCommandPaletteState.Executing => "executing",
      FsusCommandPaletteState.Failed => "failed",
      _ => "closed",
    };
    var nextName = AccessibleName ?? "Command palette";
    if (!string.Equals(lastAccessibleName, nextName, StringComparison.Ordinal))
    {
      lastAccessibleName = nextName;
      AutomationProperties.SetName(this, nextName);
    }
    var nextItemStatus = State == FsusCommandPaletteState.Closed
      ? "closed"
      : $"{stateLower}, {nextStatusText}";
    if (!string.Equals(lastItemStatus, nextItemStatus, StringComparison.Ordinal))
    {
      lastItemStatus = nextItemStatus;
      AutomationProperties.SetItemStatus(this, nextItemStatus);
    }
  }

  private static string ResolveHeader(FsusNativeMenuItemModel node) =>
    node.Command?.Label ?? node.Header ?? node.Id;

  private static async Task CompleteKeyAsync(ValueTask<bool> pending) =>
    await pending;

  private sealed class ResolvedEntry(
    FsusNativeMenuItemModel node,
    FsusPlatformCommand? command,
    FsusCommandPaletteResult result)
  {
    public FsusNativeMenuItemModel Node { get; } = node;
    public FsusPlatformCommand? Command { get; } = command;
    public FsusCommandPaletteResult Result { get; } = result;
  }
}
