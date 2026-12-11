using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Input;
using FsusUI.Avalonia.Overlay;
using System.Collections.ObjectModel;
using System.Globalization;

namespace FsusUI.Avalonia.Controls;

public sealed class FsusCascaderPathSelectedEventArgs(
  IReadOnlyList<object?> selectedValues,
  IReadOnlyList<string> selectedLabels) : EventArgs
{
  public IReadOnlyList<object?> SelectedValues { get; } = selectedValues;
  public IReadOnlyList<string> SelectedLabels { get; } = selectedLabels;
}

public sealed class FsusCascaderNode(
  object? value,
  string label)
{
  public object? Value { get; } = value;
  public string Label { get; } = label;
  public bool IsDisabled { get; set; }
  public Collection<FsusCascaderNode> Children { get; init; } = [];
}

public class FsusCascaderPanel : ContentControl
{
  private readonly List<IReadOnlyList<FsusCascaderNode>> columns = [];
  private readonly ReadOnlyCollection<IReadOnlyList<FsusCascaderNode>> columnsReadOnly;
  private readonly List<FsusCascaderNode> activePath = [];
  private readonly List<FsusCascaderNode> selectedPath = [];
  private readonly List<int> highlightedIndexes = [];
  private readonly ReadOnlyCollection<int> highlightedIndexesReadOnly;
  private string cachedSelectedLabel = string.Empty;

  public FsusCascaderPanel()
  {
    columnsReadOnly = columns.AsReadOnly();
    highlightedIndexesReadOnly = highlightedIndexes.AsReadOnly();
    FsusComponentClasses.SetBaseClasses(this, "fsus-cascader-panel");
    Focusable = true;
    SyncState();
  }

  public event EventHandler<FsusCascaderPathSelectedEventArgs>? PathSelected;

  public Collection<FsusCascaderNode> Nodes { get; } = [];
  public IReadOnlyList<IReadOnlyList<FsusCascaderNode>> Columns => columnsReadOnly;
  public IReadOnlyList<int> HighlightedIndexes => highlightedIndexesReadOnly;
  public IReadOnlyList<object?> ActivePathValues => ExtractValues(activePath);
  public IReadOnlyList<object?> SelectedPathValues => ExtractValues(selectedPath);
  public IReadOnlyList<string> SelectedPathLabels => ExtractLabels(selectedPath);
  public object? SelectedValue => selectedPath.Count > 0 ? selectedPath[^1].Value : null;
  public string SelectedLabel => cachedSelectedLabel;

  private static object?[] ExtractValues(List<FsusCascaderNode> path)
  {
    if (path.Count == 0) return Array.Empty<object?>();
    var arr = new object?[path.Count];
    for (var i = 0; i < path.Count; i += 1) arr[i] = path[i].Value;
    return arr;
  }

  private static string[] ExtractLabels(List<FsusCascaderNode> path)
  {
    if (path.Count == 0) return Array.Empty<string>();
    var arr = new string[path.Count];
    for (var i = 0; i < path.Count; i += 1) arr[i] = path[i].Label;
    return arr;
  }

  private void UpdateSelectedLabelCache()
  {
    if (selectedPath.Count == 0)
    {
      cachedSelectedLabel = string.Empty;
    }
    else if (selectedPath.Count == 1)
    {
      cachedSelectedLabel = selectedPath[0].Label;
    }
    else
    {
      cachedSelectedLabel = string.Join(" / ", ExtractLabels(selectedPath));
    }
  }

  public void RefreshColumns()
  {
    columns.Clear();
    highlightedIndexes.Clear();
    columns.Add(Nodes);
    highlightedIndexes.Add(FindFirstEnabledIndex(Nodes));
    SyncState();
  }

  public bool NavigateTo(object? value)
  {
    EnsureColumns();
    var columnIndex = Math.Max(0, columns.Count - 1);
    var column = columns[columnIndex];
    FsusCascaderNode? node = null;
    for (var i = 0; i < column.Count; i += 1)
    {
      if (ValuesEqual(column[i].Value, value))
      {
        node = column[i];
        break;
      }
    }
    if (node is null || node.IsDisabled)
    {
      return false;
    }

    while (activePath.Count > columnIndex)
    {
      activePath.RemoveAt(activePath.Count - 1);
    }

    activePath.Add(node);
    RebuildColumnsFromActivePath();
    SyncState();
    return true;
  }

  public bool SelectPath(IEnumerable<object?> values)
  {
    ArgumentNullException.ThrowIfNull(values);
    var nextPath = new List<FsusCascaderNode>();
    IReadOnlyList<FsusCascaderNode> currentNodes = Nodes;
    foreach (var value in values)
    {
      FsusCascaderNode? node = null;
      for (var i = 0; i < currentNodes.Count; i += 1)
      {
        if (ValuesEqual(currentNodes[i].Value, value))
        {
          node = currentNodes[i];
          break;
        }
      }
      if (node is null || node.IsDisabled)
      {
        return false;
      }

      nextPath.Add(node);
      currentNodes = node.Children;
    }

    activePath.Clear();
    for (var i = 0; i < nextPath.Count - 1; i += 1)
    {
      activePath.Add(nextPath[i]);
    }
    selectedPath.Clear();
    selectedPath.AddRange(nextPath);
    UpdateSelectedLabelCache();
    RebuildColumnsForPath(nextPath);
    EmitSelectedPath();
    SyncState();
    return true;
  }

  protected ValueTask<bool> HandleKeyAsync(Key key)
  {
    EnsureColumns();
    return key switch
    {
      Key.Down => ValueTask.FromResult(MoveHighlight(1)),
      Key.Up => ValueTask.FromResult(MoveHighlight(-1)),
      Key.Enter => ValueTask.FromResult(SelectHighlightedNode()),
      _ => ValueTask.FromResult(false),
    };
  }

  private bool SelectHighlightedNode()
  {
    var node = HighlightedNode();
    if (node is null || node.IsDisabled)
    {
      return false;
    }

    if (node.Children.Count > 0)
    {
      return NavigateTo(node.Value);
    }

    selectedPath.Clear();
    selectedPath.AddRange(activePath);
    selectedPath.Add(node);
    UpdateSelectedLabelCache();
    EmitSelectedPath();
    SyncState();
    return true;
  }

  private bool MoveHighlight(int delta)
  {
    var columnIndex = highlightedIndexes.Count - 1;
    if (columnIndex < 0)
    {
      return false;
    }

    var column = columns[columnIndex];
    if (column.Count == 0)
    {
      return false;
    }

    var current = highlightedIndexes[columnIndex] < 0 ? -1 : highlightedIndexes[columnIndex];
    for (var step = 0; step < column.Count; step++)
    {
      current = (current + delta + column.Count) % column.Count;
      if (!column[current].IsDisabled)
      {
        highlightedIndexes[columnIndex] = current;
        SyncState();
        return true;
      }
    }

    return false;
  }

  private FsusCascaderNode? HighlightedNode()
  {
    if (columns.Count == 0 || highlightedIndexes.Count == 0)
    {
      return null;
    }

    var column = columns[^1];
    var highlightedIndex = highlightedIndexes[^1];
    return highlightedIndex >= 0 && highlightedIndex < column.Count
      ? column[highlightedIndex]
      : null;
  }

  private void EnsureColumns()
  {
    if (columns.Count == 0)
    {
      RefreshColumns();
    }
  }

  private void RebuildColumnsFromActivePath()
  {
    columns.Clear();
    highlightedIndexes.Clear();
    columns.Add(Nodes);
    highlightedIndexes.Add(IndexOf(Nodes, activePath.Count > 0 ? activePath[0] : null));
    for (var i = 0; i < activePath.Count; i += 1)
    {
      var currentNodes = activePath[i].Children;
      if (currentNodes.Count == 0)
      {
        continue;
      }

      columns.Add(currentNodes);
      highlightedIndexes.Add(FindFirstEnabledIndex(currentNodes));
    }
  }

  private void RebuildColumnsForPath(IReadOnlyList<FsusCascaderNode> path)
  {
    columns.Clear();
    highlightedIndexes.Clear();
    columns.Add(Nodes);
    var currentNodes = Nodes;
    for (var i = 0; i < path.Count; i += 1)
    {
      var node = path[i];
      highlightedIndexes.Add(IndexOf(currentNodes, node));
      currentNodes = node.Children;
      if (currentNodes.Count > 0)
      {
        columns.Add(currentNodes);
      }
    }
  }

  private void EmitSelectedPath()
  {
    PathSelected?.Invoke(
      this,
      new FsusCascaderPathSelectedEventArgs(SelectedPathValues, SelectedPathLabels));
  }

  private void SyncState()
  {
    FsusComponentClasses.Ensure(this, "fsus-empty", selectedPath.Count == 0);
    FsusComponentClasses.Ensure(this, "fsus-selected", selectedPath.Count > 0);
    AutomationProperties.SetName(this, SelectedLabel);
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Tree);
    AutomationProperties.SetItemStatus(
      this,
      selectedPath.Count == 0
        ? "empty"
        : $"selected depth {selectedPath.Count.ToString(CultureInfo.InvariantCulture)}");
  }

  private static int IndexOf(IReadOnlyList<FsusCascaderNode> nodes, FsusCascaderNode? node)
  {
    if (node is null)
    {
      return FindFirstEnabledIndex(nodes);
    }

    for (var index = 0; index < nodes.Count; index++)
    {
      if (ReferenceEquals(nodes[index], node))
      {
        return index;
      }
    }

    return FindFirstEnabledIndex(nodes);
  }

  private static int FindFirstEnabledIndex(IReadOnlyList<FsusCascaderNode> nodes)
  {
    for (var index = 0; index < nodes.Count; index++)
    {
      if (!nodes[index].IsDisabled)
      {
        return index;
      }
    }

    return -1;
  }

  private static bool ValuesEqual(object? first, object? second) =>
    EqualityComparer<object?>.Default.Equals(first, second);
}

public class FsusCascader : ContentControl, IFsusOverlayLifecycle
{
  private FsusCascaderPanel panel = new();
  private FsusOverlayHost? overlayHost;

  public FsusCascader()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-cascader");
    Focusable = true;
    panel.PathSelected += HandlePanelPathSelected;
    SyncState();
  }

  public string? AccessibleName { get; set; }
  public FsusAnchoredPlacement Placement { get; set; } = FsusAnchoredPlacement.BottomStart;
  public Rect AnchorBounds { get; set; } = new(0, 0, 240, 32);
  public Size OverlaySize { get; set; } = new(320, 280);
  public Rect ViewportBounds { get; set; } = new(0, 0, 1920, 1080);
  public FsusOverlayEntry? OverlayEntry { get; private set; }
  public bool IsOpen { get; private set; }
  public object? SelectedValue => Panel.SelectedValue;
  public IReadOnlyList<object?> SelectedPathValues => Panel.SelectedPathValues;
  public string SelectedLabel => Panel.SelectedLabel;

  public FsusCascaderPanel Panel
  {
    get => panel;
    set
    {
      panel.PathSelected -= HandlePanelPathSelected;
      panel = value ?? new FsusCascaderPanel();
      panel.PathSelected += HandlePanelPathSelected;
      SyncState();
    }
  }

  public FsusOverlayEntry Open(FsusOverlayHost host)
  {
    ArgumentNullException.ThrowIfNull(host);
    Panel.RefreshColumns();
    return IsOpen && OverlayEntry is not null
      ? OverlayEntry
      : host.Open(this, CreateOverlayOptions());
  }

  public bool SelectPath(IEnumerable<object?> values)
  {
    var selected = Panel.SelectPath(values);
    SyncState();
    return selected;
  }

  public ValueTask<bool> CloseAsync()
  {
    if (OverlayEntry is null || overlayHost is null)
    {
      return ValueTask.FromResult(false);
    }

    return overlayHost.CloseAsync(OverlayEntry);
  }

  public void OnOverlayOpened(FsusOverlayEntry entry)
  {
    OverlayEntry = entry;
    overlayHost = entry.Content.Parent as FsusOverlayHost;
    IsOpen = true;
    SyncState();
  }

  public void OnOverlayClosed(FsusOverlayCloseReason reason)
  {
    OverlayEntry = null;
    overlayHost = null;
    IsOpen = false;
    SyncState();
  }

  private void HandlePanelPathSelected(object? sender, FsusCascaderPathSelectedEventArgs args) =>
    SyncState();

  private void SyncState()
  {
    var pathCount = SelectedPathValues.Count;
    FsusComponentClasses.Ensure(this, "fsus-open", IsOpen);
    FsusComponentClasses.Ensure(this, "fsus-empty", pathCount == 0);
    FsusComponentClasses.Ensure(this, "fsus-selected", pathCount > 0);
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(AccessibleName, SelectedLabel));
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.ComboBox);
    AutomationProperties.SetItemStatus(
      this,
      $"{(IsOpen ? "open" : "closed")} {pathCount.ToString(CultureInfo.InvariantCulture)} levels");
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
