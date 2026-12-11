using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Controls.Templates;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.Threading;
using Avalonia.VisualTree;
using FsusUI.Avalonia.Overlay;
using System.Collections.ObjectModel;
using System.Globalization;

namespace FsusUI.Avalonia.Controls;

public partial class FsusTree
{
  private readonly record struct RowBoundState(
    FsusTreeRowContext Context,
    string Label,
    double MinHeight,
    Thickness Padding);

  private readonly Dictionary<Border, RowBoundState> rowBoundStates = [];
  private readonly Stack<Border> recycledRowPool = [];
  private readonly Dictionary<string, Border> reusableRowsScratch = new(StringComparer.Ordinal);
  private const int MaxRecycledRowPoolSize = 64;

  internal void RefreshRows(bool preferRecycle = false)
  {
    SelectRowHost();
    if (expansionRowContexts is { } previousContexts && ReconcileExpansionRows(previousContexts))
    {
      return;
    }
    var rowNodes = RowNodes;
    var resolvedMinHeight = ResolveRowMinHeight();
    var resolvedPadding = ResolveRowPadding();
    if (!usingViewport && RowPresenter is null && ActiveInlineEdit is null &&
      rowNodes.Count > 0 &&
      (preferRecycle || rowsPanel.Children.Count == rowNodes.Count) &&
      TryRefreshRowsByKey(rowNodes, resolvedMinHeight, resolvedPadding))
    {
      return;
    }

    renderedRows.Clear();
    rowNodeViews.Clear();
    rowBoundStates.Clear();
    RowChildren.Clear();
    var hasCreateEdit = ActiveInlineEdit is { Kind: FsusTreeInlineEditKind.Create };
    if (!hasCreateEdit && rowNodes.Count > 0)
    {
      var builtRows = new Control[rowNodes.Count];
      for (var i = 0; i < rowNodes.Count; i += 1)
      {
        var view = rowNodes[i];
        var context = CreateRowContext(view);
        var row = BuildRow(view, context, resolvedMinHeight, resolvedPadding);
        renderedRows[view.Node.Key] = row;
        rowNodeViews[row] = view;
        rowBoundStates[row] = new RowBoundState(context, view.Node.Label, resolvedMinHeight, resolvedPadding);
        builtRows[i] = row;
      }
      if (!usingViewport)
      {
        rowsPanel.Children.AddRange(builtRows);
      }
      else
      {
        virtualRows.AddRange(builtRows);
      }
      return;
    }

    for (var i = 0; i < rowNodes.Count; i += 1)
    {
      var view = rowNodes[i];
      var node = view.Node;
      var context = CreateRowContext(view);
      var row = BuildRow(view, context, resolvedMinHeight, resolvedPadding);
      renderedRows[node.Key] = row;
      rowNodeViews[row] = view;
      rowBoundStates[row] = new RowBoundState(context, node.Label, resolvedMinHeight, resolvedPadding);
      RowChildren.Add(row);

      if (
        ActiveInlineEdit is
        {
          Kind: FsusTreeInlineEditKind.Create,
          ParentKey: var parentKey,
        } && parentKey == node.Key)
      {
        RowChildren.Add(BuildTransientInlineEditRow(view.Level + 1));
      }
    }

    if (ActiveInlineEdit is { Kind: FsusTreeInlineEditKind.Create, ParentKey: null })
    {
      RowChildren.Add(BuildTransientInlineEditRow(1));
    }
  }

  private bool TryRefreshRowsByKey(
    IReadOnlyList<FsusTreeNodeView> rowNodes,
    double resolvedMinHeight,
    Thickness resolvedPadding)
  {
    // Verify all existing children are standard Border { Child: FsusTreeLabel } rows
    // and that desired row keys are unique (duplicate keys use the fresh rebuild path).
    var existingCount = rowsPanel.Children.Count;
    for (var i = 0; i < existingCount; i += 1)
    {
      if (rowsPanel.Children[i] is not Border { Child: FsusTreeLabel })
      {
        return false;
      }
    }

    visibleKeysScratch.Clear();
    for (var i = 0; i < rowNodes.Count; i += 1)
    {
      if (!visibleKeysScratch.Add(rowNodes[i].Node.Key))
      {
        return false;
      }
    }

    // Separate surviving rows (already bound to a key still in the viewport) from leaving rows.
    reusableRowsScratch.Clear();
    staleRowKeysScratch.Clear();
    foreach (var pair in renderedRows)
    {
      if (visibleKeysScratch.Contains(pair.Key) && pair.Value.Child is FsusTreeLabel)
      {
        reusableRowsScratch[pair.Key] = pair.Value;
      }
      else
      {
        staleRowKeysScratch.Add(pair.Key);
      }
    }

    for (var i = 0; i < staleRowKeysScratch.Count; i += 1)
    {
      var staleKey = staleRowKeysScratch[i];
      if (renderedRows.Remove(staleKey, out var staleRow))
      {
        rowNodeViews.Remove(staleRow);
        rowBoundStates.Remove(staleRow);
        rowsPanel.Children.Remove(staleRow);
        if (staleRow.Child is FsusTreeLabel && recycledRowPool.Count < MaxRecycledRowPoolSize)
        {
          recycledRowPool.Push(staleRow);
        }
      }
    }

    // Bind entering rows from the recycled pool (avoiding allocations & RowChildren.Clear())
    // and skip rebinding for surviving rows whose context/label/metrics did not change.
    for (var i = 0; i < rowNodes.Count; i += 1)
    {
      var view = rowNodes[i];
      var nodeKey = view.Node.Key;
      var context = CreateRowContext(view);
      var desiredState = new RowBoundState(context, view.Node.Label, resolvedMinHeight, resolvedPadding);

      Border row;
      var isNewlyAddedToPanel = false;
      if (reusableRowsScratch.TryGetValue(nodeKey, out var existingRow))
      {
        row = existingRow;
        if (!rowBoundStates.TryGetValue(row, out var prevState) || prevState != desiredState)
        {
          var margin = ResolveRowIndent(view.Level);
          if (row.Margin != margin)
          {
            row.Margin = margin;
          }
          ApplyRowState(row, context, resolvedMinHeight, resolvedPadding);
          UpdateNodeContentInPlace(row, view, context);
          rowBoundStates[row] = desiredState;
        }
      }
      else
      {
        if (recycledRowPool.Count > 0)
        {
          row = recycledRowPool.Pop();
          var margin = ResolveRowIndent(view.Level);
          if (row.Margin != margin)
          {
            row.Margin = margin;
          }
          ApplyRowState(row, context, resolvedMinHeight, resolvedPadding);
          UpdateNodeContentInPlace(row, view, context);
        }
        else
        {
          row = BuildRow(view, context, resolvedMinHeight, resolvedPadding);
        }
        renderedRows[nodeKey] = row;
        rowBoundStates[row] = desiredState;
        isNewlyAddedToPanel = true;
      }

      rowNodeViews[row] = view;

      if (isNewlyAddedToPanel)
      {
        if (i >= rowsPanel.Children.Count)
        {
          rowsPanel.Children.Add(row);
        }
        else
        {
          rowsPanel.Children.Insert(i, row);
        }
      }
      else if (i >= rowsPanel.Children.Count || !ReferenceEquals(rowsPanel.Children[i], row))
      {
        var currentIndex = rowsPanel.Children.IndexOf(row);
        if (currentIndex >= 0)
        {
          rowsPanel.Children.Move(currentIndex, i);
        }
        else if (i >= rowsPanel.Children.Count)
        {
          rowsPanel.Children.Add(row);
        }
        else
        {
          rowsPanel.Children.Insert(i, row);
        }
      }
    }

    // Trim any unexpected trailing controls into the pool (never leaving hidden children).
    while (rowsPanel.Children.Count > rowNodes.Count)
    {
      var lastIndex = rowsPanel.Children.Count - 1;
      var trailing = rowsPanel.Children[lastIndex];
      rowsPanel.Children.RemoveAt(lastIndex);
      if (trailing is Border trailingBorder)
      {
        rowNodeViews.Remove(trailingBorder);
        rowBoundStates.Remove(trailingBorder);
        if (trailingBorder.Child is FsusTreeLabel && recycledRowPool.Count < MaxRecycledRowPoolSize)
        {
          recycledRowPool.Push(trailingBorder);
        }
      }
    }

    reusableRowsScratch.Clear();
    return true;
  }

  private readonly HashSet<string> visibleKeysScratch = new(StringComparer.Ordinal);
  private readonly List<string> staleRowKeysScratch = [];

  private bool ReconcileExpansionRows(Dictionary<string, FsusTreeRowContext> previousContexts)
  {
    var rowNodes = RowNodes;
    visibleKeysScratch.Clear();
    for (var i = 0; i < rowNodes.Count; i += 1)
    {
      if (!visibleKeysScratch.Add(rowNodes[i].Node.Key))
      {
        return false;
      }
    }

    staleRowKeysScratch.Clear();
    foreach (var key in renderedRows.Keys)
    {
      if (!visibleKeysScratch.Contains(key))
      {
        staleRowKeysScratch.Add(key);
      }
    }
    var addedEstimate = rowNodes.Count - (renderedRows.Count - staleRowKeysScratch.Count);
    var useBatchSync = staleRowKeysScratch.Count > 4 || addedEstimate > 4;

    for (var i = 0; i < staleRowKeysScratch.Count; i += 1)
    {
      var key = staleRowKeysScratch[i];
      var oldRow = renderedRows[key];
      if (!useBatchSync)
      {
        RowChildren.Remove(oldRow);
      }
      renderedRows.Remove(key);
      rowNodeViews.Remove(oldRow);
      rowBoundStates.Remove(oldRow);
    }

    var resolvedMinHeight = ResolveRowMinHeight();
    var resolvedPadding = ResolveRowPadding();
    Control[]? orderedRows = useBatchSync ? new Control[rowNodes.Count] : null;
    for (var index = 0; index < rowNodes.Count; index++)
    {
      var view = rowNodes[index];
      var context = CreateRowContext(view);
      if (!renderedRows.TryGetValue(context.Key, out var row))
      {
        row = BuildRow(view, context, resolvedMinHeight, resolvedPadding);
        renderedRows.Add(context.Key, row);
        rowNodeViews[row] = view;
        rowBoundStates[row] = new RowBoundState(context, view.Node.Label, resolvedMinHeight, resolvedPadding);
        if (orderedRows is not null)
        {
          orderedRows[index] = row;
        }
        else
        {
          RowChildren.Insert(index, row);
        }
      }
      else
      {
        if (!previousContexts.TryGetValue(context.Key, out var previous) ||
          !ReferenceEquals(previous.Node, context.Node) || previous.Level != context.Level ||
          previous.Position != context.Position || previous.SetSize != context.SetSize)
        {
          if (orderedRows is null)
          {
            RowChildren.Remove(row);
          }
          rowNodeViews.Remove(row);
          rowBoundStates.Remove(row);
          row = BuildRow(view, context, resolvedMinHeight, resolvedPadding);
          renderedRows[context.Key] = row;
          rowNodeViews[row] = view;
          rowBoundStates[row] = new RowBoundState(context, view.Node.Label, resolvedMinHeight, resolvedPadding);
          if (orderedRows is not null)
          {
            orderedRows[index] = row;
          }
          else
          {
            RowChildren.Insert(index, row);
          }
        }
        else
        {
          rowNodeViews[row] = view;
          if (orderedRows is not null)
          {
            orderedRows[index] = row;
          }
          else if (!ReferenceEquals(RowChildren[index], row))
          {
            RowChildren.Remove(row);
            RowChildren.Insert(index, row);
          }
          if (previous != context)
          {
            ApplyRowState(row, context, resolvedMinHeight, resolvedPadding);
            UpdateNodeContentInPlace(row, view, context);
            rowBoundStates[row] = new RowBoundState(context, view.Node.Label, resolvedMinHeight, resolvedPadding);
          }
        }
      }
    }
    if (orderedRows is not null)
    {
      RowChildren.Clear();
      if (!usingViewport)
      {
        rowsPanel.Children.AddRange(orderedRows);
      }
      else
      {
        virtualRows.AddRange(orderedRows);
      }
    }
    return true;
  }

  private Thickness ResolveRowPadding() =>
    RowPadding ?? global::FsusUI.Avalonia.FsusTokens.Space2Thickness;

  private Border BuildRow(FsusTreeNodeView view, FsusTreeRowContext context) =>
    BuildRow(
      view,
      context,
      ResolveRowMinHeight(),
      ResolveRowPadding());

  private static Thickness ResolveRowIndent(int level) =>
    level > 1
      ? new Thickness((level - 1) * global::FsusUI.Avalonia.FsusTokens.Space5Thickness.Left, 0, 0, 0)
      : default;

  private Border BuildRow(
    FsusTreeNodeView view,
    FsusTreeRowContext context,
    double minHeight,
    Thickness padding)
  {
    var label = BuildNodeContent(view, context);
    Border row = usingViewport ? new FsusTreeViewportRow(viewportItems!) : new Border();
    row.Child = label;
    if (view.Level > 1)
    {
      row.Margin = ResolveRowIndent(view.Level);
    }
    FsusComponentClasses.SetBaseClasses(row, "fsus-tree-row");
    ApplyRowState(row, context, minHeight, padding, isNewRow: true);
    return row;
  }

  private void OnRowsHostPointerPressed(object? sender, PointerPressedEventArgs e)
  {
    if (e.Handled)
    {
      return;
    }
    for (Visual? current = e.Source as Visual; current is not null && !ReferenceEquals(current, sender); current = current.GetVisualParent())
    {
      if (current is Border border && rowNodeViews.TryGetValue(border, out var view))
      {
        HandleRowPointerPressed(view, border, e);
        return;
      }
    }
  }

  private void RefreshNodeSelectionFocus(string key)
  {
    if (RowPresenter is not null)
    {
      RefreshNodePresentation(key);
      return;
    }
    if (string.IsNullOrEmpty(key) || !renderedRows.TryGetValue(key, out var row))
    {
      return;
    }
    FsusTreeNodeView view;
    if (rowNodeViews.TryGetValue(row, out var cachedView) && cachedView.Node.Key == key)
    {
      view = cachedView;
    }
    else if (TryGetFlattenedIndex(key, out var idx) && idx >= 0 && idx < flattenedNodes.Count)
    {
      view = flattenedNodes[idx];
    }
    else
    {
      return;
    }
    var node = view.Node;
    var isSelected = selectedKeys.Contains(key);
    var isFocused = FocusedKey == key;
    row.Classes.Set("fsus-selected", isSelected);
    row.Classes.Set("fsus-focused", isFocused);
    var expandable = IsExpandable(node);
    var expanded = expandable && expandedKeys.Contains(key);
    var lazy = lazyLoadStates.TryGetValue(key, out var lazyState) ? lazyState : (FsusTreeLazyLoadState?)null;
    AutomationProperties.SetItemStatus(row, FormatRowItemStatus(isSelected, expandable, expanded, lazy, view.Level));
    if (rowBoundStates.TryGetValue(row, out var prevState))
    {
      rowBoundStates[row] = prevState with { Context = CreateRowContext(view) };
    }
  }

  private static readonly string[] IdleItemStatusCache = BuildIdleItemStatusCache();

  private static string[] BuildIdleItemStatusCache()
  {
    // 2 (selected) * 3 (leaf/collapsed/expanded) * 16 (levels 1..16) = 96 entries
    var table = new string[96];
    for (var sel = 0; sel < 2; sel += 1)
    {
      var selStr = sel == 1 ? "selected" : "not selected";
      for (var exp = 0; exp < 3; exp += 1)
      {
        var expStr = exp == 0 ? "leaf" : exp == 1 ? "collapsed" : "expanded";
        for (var lvl = 1; lvl <= 16; lvl += 1)
        {
          table[((sel * 3) + exp) * 16 + (lvl - 1)] =
            $"{selStr}, {expStr}, idle, level {lvl.ToString(CultureInfo.InvariantCulture)}";
        }
      }
    }
    return table;
  }

  private static string FormatRowItemStatus(
    bool isSelected,
    bool isExpandable,
    bool isExpanded,
    FsusTreeLazyLoadState? lazyLoadState,
    int level)
  {
    if (lazyLoadState is null && level >= 1 && level <= 16)
    {
      var expIdx = !isExpandable ? 0 : isExpanded ? 2 : 1;
      return IdleItemStatusCache[((isSelected ? 3 : 0) + expIdx) * 16 + (level - 1)];
    }
    var loadState = lazyLoadState switch
    {
      FsusTreeLazyLoadState.Started => "started",
      FsusTreeLazyLoadState.Completed => "completed",
      FsusTreeLazyLoadState.Canceled => "canceled",
      FsusTreeLazyLoadState.Failed => "failed",
      _ => "idle",
    };
    return $"{(isSelected ? "selected" : "not selected")}, " +
      $"{(isExpandable ? isExpanded ? "expanded" : "collapsed" : "leaf")}, " +
      $"{loadState}, level {level.ToString(CultureInfo.InvariantCulture)}";
  }

  private void UpdateNodeContentInPlace(Border row, FsusTreeNodeView view, FsusTreeRowContext context)
  {
    if (RowPresenter is null &&
      !(ActiveInlineEdit is { Kind: FsusTreeInlineEditKind.Rename, Key: var editKey } && editKey == view.Node.Key) &&
      row.Child is FsusTreeLabel existingLabel)
    {
      var statePrefix = context.IsExpandable
        ? context.IsExpanded ? "▾" : "▸"
        : " ";
      var nextText = $"{statePrefix} {view.Node.Label}";
      if (!string.Equals(existingLabel.Text, nextText, StringComparison.Ordinal))
      {
        existingLabel.Text = nextText;
      }
      return;
    }

    row.Child = BuildNodeContent(view, context);
  }

  private Control BuildNodeContent(FsusTreeNodeView view, FsusTreeRowContext context)
  {
    if (
      ActiveInlineEdit is
      {
        Kind: FsusTreeInlineEditKind.Rename,
        Key: var editKey,
      } && editKey == view.Node.Key)
    {
      return BuildInlineEditContent(view.Node.Label);
    }

    if (RowPresenter is not null)
    {
      return RowPresenter(context);
    }

    var statePrefix = context.IsExpandable
      ? context.IsExpanded ? "▾" : "▸"
      : " ";
    return new FsusTreeLabel
    {
      Text = $"{statePrefix} {view.Node.Label}",
      VerticalAlignment = global::Avalonia.Layout.VerticalAlignment.Center,
      TextTrimming = global::Avalonia.Media.TextTrimming.CharacterEllipsis,
    };
  }

  private FsusTreeRowContext CreateRowContext(FsusTreeNodeView view)
  {
    var node = view.Node;
    var expandable = IsExpandable(node);
    return new FsusTreeRowContext(
      node.Key,
      node,
      node.Payload,
      view.Level,
      view.Position,
      view.SetSize,
      node.IsDisabled,
      selectedKeys.Contains(node.Key),
      checkedKeys.Contains(node.Key),
      FocusedKey == node.Key,
      expandable && expandedKeys.Contains(node.Key),
      expandable,
      lazyLoadStates.TryGetValue(node.Key, out var lazyLoadState) ? lazyLoadState : null);
  }

  private void ApplyRowState(Border row, FsusTreeRowContext context) =>
    ApplyRowState(
      row,
      context,
      ResolveRowMinHeight(),
      RowPadding ?? global::FsusUI.Avalonia.FsusTokens.Space2Thickness);

  private static void ApplyRowState(
    Border row,
    FsusTreeRowContext context,
    double minHeight,
    Thickness padding,
    bool isNewRow = false)
  {
    row.MinHeight = minHeight;
    row.Padding = padding;
    if (!isNewRow || context.IsDisabled)
    {
      row.IsEnabled = !context.IsDisabled;
    }
    if (!isNewRow || context.IsSelected)
    {
      FsusComponentClasses.Ensure(row, "fsus-selected", context.IsSelected);
    }
    if (!isNewRow || context.IsFocused)
    {
      FsusComponentClasses.Ensure(row, "fsus-focused", context.IsFocused);
    }
    if (!isNewRow || context.IsDisabled)
    {
      FsusComponentClasses.Ensure(row, "fsus-disabled", context.IsDisabled);
    }
    if (!isNewRow || context.IsExpandable)
    {
      FsusComponentClasses.Ensure(row, "fsus-expandable", context.IsExpandable);
    }
    AutomationProperties.SetAutomationId(row, $"fsus-tree-node-{context.Key}");
    AutomationProperties.SetName(row, context.Node.Label);
    AutomationProperties.SetControlTypeOverride(row, AutomationControlType.TreeItem);
    AutomationProperties.SetPositionInSet(row, context.Position);
    AutomationProperties.SetSizeOfSet(row, context.SetSize);
    AutomationProperties.SetLiveSetting(row, AutomationLiveSetting.Polite);
    AutomationProperties.SetItemStatus(
      row,
      FormatRowItemStatus(
        context.IsSelected,
        context.IsExpandable,
        context.IsExpanded,
        context.LazyLoadState,
        context.Level));
  }

  private double ResolveRowMinHeight() =>
    RowMinHeight ??
    (Application.Current?.Resources[
      global::FsusUI.Avalonia.FsusTokens.DensityControlDefaultYResourceKey] is double
      currentDensityHeight
        ? currentDensityHeight
        : global::FsusUI.Avalonia.FsusTokens.DensityControlDefaultYDouble);

  private Border BuildTransientInlineEditRow(int level)
  {
    var edit = ActiveInlineEdit!;
    var row = new Border
    {
      Child = BuildInlineEditContent("New item"),
      MinHeight = global::FsusUI.Avalonia.FsusTokens.DensityControlDefaultYDouble,
      Padding = global::FsusUI.Avalonia.FsusTokens.Space2Thickness,
      Margin = new Thickness(
        Math.Max(0, level - 1) *
        global::FsusUI.Avalonia.FsusTokens.Space5Thickness.Left,
        0,
        0,
        0),
      Focusable = false,
    };
    FsusComponentClasses.SetBaseClasses(row, "fsus-tree-row");
    FsusComponentClasses.Ensure(row, "fsus-focused", true);
    FsusComponentClasses.Ensure(row, "fsus-tree-inline-create", true);
    AutomationProperties.SetAutomationId(row, $"fsus-tree-node-{edit.Key}");
    AutomationProperties.SetName(row, "New item");
    AutomationProperties.SetControlTypeOverride(row, AutomationControlType.TreeItem);
    AutomationProperties.SetLiveSetting(row, AutomationLiveSetting.Polite);
    AutomationProperties.SetItemStatus(
      row,
      string.IsNullOrWhiteSpace(edit.ValidationError)
        ? $"editing create, level {level.ToString(CultureInfo.InvariantCulture)}"
        : $"editing create, invalid, level {level.ToString(CultureInfo.InvariantCulture)}");
    renderedRows[edit.Key] = row;
    return row;
  }

  private Control BuildInlineEditContent(string accessibleTargetName)
  {
    var edit = ActiveInlineEdit!;
    var editor = new TextBox
    {
      Text = edit.Text,
      HorizontalAlignment = global::Avalonia.Layout.HorizontalAlignment.Stretch,
    };
    FsusComponentClasses.Ensure(editor, "fsus-tree-inline-editor", true);
    FsusComponentClasses.Ensure(
      editor,
      "fsus-invalid",
      !string.IsNullOrWhiteSpace(edit.ValidationError));
    AutomationProperties.SetAutomationId(editor, $"fsus-tree-inline-editor-{edit.Key}");
    AutomationProperties.SetName(
      editor,
      edit.Kind == FsusTreeInlineEditKind.Rename
        ? $"Rename {accessibleTargetName}"
        : "New item name");
    AutomationProperties.SetHelpText(editor, edit.ValidationError ?? string.Empty);
    AutomationProperties.SetItemStatus(
      editor,
      string.IsNullOrWhiteSpace(edit.ValidationError)
        ? $"editing {edit.Kind.ToString().ToLowerInvariant()}"
        : $"editing {edit.Kind.ToString().ToLowerInvariant()}, invalid");
    editor.PropertyChanged += (_, args) =>
    {
      if (
        args.Property == TextBox.TextProperty &&
        ReferenceEquals(ActiveInlineEdit, edit) &&
        ReferenceEquals(inlineEditor, editor))
      {
        edit.Text = editor.Text ?? string.Empty;
        if (edit.ValidationError is not null)
        {
          edit.ValidationError = null;
          FsusComponentClasses.Ensure(editor, "fsus-invalid", false);
          AutomationProperties.SetHelpText(editor, string.Empty);
          AutomationProperties.SetItemStatus(
            editor,
            $"editing {edit.Kind.ToString().ToLowerInvariant()}");
        }
      }
    };
    editor.KeyDown += (_, e) =>
    {
      if (e.Handled)
      {
        return;
      }

      if (e.Key == Key.Enter)
      {
        CommitInlineEdit();
        e.Handled = true;
      }
      else if (e.Key == Key.Escape)
      {
        CancelInlineEdit(FsusTreeInlineEditCancelReason.Escape);
        e.Handled = true;
      }
    };
    inlineEditor = editor;
    FocusInlineEditor(editor, edit);

    if (string.IsNullOrWhiteSpace(edit.ValidationError))
    {
      return editor;
    }

    var error = new TextBlock
    {
      Text = edit.ValidationError,
      TextWrapping = global::Avalonia.Media.TextWrapping.Wrap,
    };
    FsusComponentClasses.SetBaseClasses(error, "fsus-tree-inline-error");
    return new StackPanel
    {
      Spacing = global::FsusUI.Avalonia.FsusTokens.Space1Thickness.Left,
      Children = { editor, error },
    };
  }

  private void FocusInlineEditor(
    TextBox editor,
    FsusTreeInlineEditState edit)
  {
    Dispatcher.UIThread.Post(() =>
    {
      if (!ReferenceEquals(ActiveInlineEdit, edit) || !ReferenceEquals(inlineEditor, editor))
      {
        return;
      }

      editor.Focus();
      if (edit.SelectAllOnFocus)
      {
        editor.SelectAll();
        edit.SelectAllOnFocus = false;
      }
      else
      {
        editor.CaretIndex = editor.Text?.Length ?? 0;
      }
    });
  }

  private bool CancelInlineEdit(FsusTreeInlineEditCancelReason reason)
  {
    var edit = ActiveInlineEdit;
    if (edit is null)
    {
      return false;
    }

    ActiveInlineEdit = null;
    DetachInlineEditPointerGuard();
    FocusedKey = ResolveInlineEditReturnFocus(edit);
    RefreshView();
    InlineEditCanceled?.Invoke(this, new FsusTreeInlineEditCanceledEventArgs(
      edit.Kind,
      edit.Key,
      edit.ParentKey,
      edit.Text,
      reason));
    return true;
  }

  private string ResolveInlineEditReturnFocus(FsusTreeInlineEditState edit)
  {
    if (FindNode(edit.PreviousFocusedKey) is not null)
    {
      return edit.PreviousFocusedKey;
    }

    if (edit.ParentKey is not null && FindNode(edit.ParentKey) is not null)
    {
      return edit.ParentKey;
    }

    return flattenedNodes.FirstOrDefault()?.Node.Key ?? string.Empty;
  }

  private void AttachInlineEditPointerGuard()
  {
    if (
      ActiveInlineEdit is null ||
      inlineEditTopLevel is not null ||
      TopLevel.GetTopLevel(this) is not { } topLevel)
    {
      return;
    }

    inlineEditTopLevel = topLevel;
    topLevel.AddHandler(
      InputElement.PointerPressedEvent,
      OnTopLevelPointerPressed,
      RoutingStrategies.Tunnel,
      handledEventsToo: true);
  }

  private void DetachInlineEditPointerGuard()
  {
    inlineEditTopLevel?.RemoveHandler(
      InputElement.PointerPressedEvent,
      OnTopLevelPointerPressed);
    inlineEditTopLevel = null;
    inlineEditor = null;
  }

  private void OnTopLevelPointerPressed(object? sender, PointerPressedEventArgs e)
  {
    if (
      ActiveInlineEdit is null ||
      inlineEditor is null ||
      e.Source is Visual source &&
      (ReferenceEquals(source, inlineEditor) || inlineEditor.IsVisualAncestorOf(source)))
    {
      return;
    }

    if (CancelInlineEdit(FsusTreeInlineEditCancelReason.PointerOutside))
    {
      e.Handled = true;
    }
  }

  private void HandleRowPointerPressed(
    FsusTreeNodeView view,
    Border row,
    PointerPressedEventArgs e)
  {
    if (e.Handled || view.Node.IsDisabled)
    {
      return;
    }

    var point = e.GetCurrentPoint(row);
    if (point.Properties.IsRightButtonPressed)
    {
      var rowAnchor = ResolveNodeAnchorBounds(view.Node.Key);
      var pointerAnchor = new Rect(
        rowAnchor.X + point.Position.X,
        rowAnchor.Y + point.Position.Y,
        1,
        1);
      Focus();
      if (RequestNodeContext(
        view.Node.Key,
        FsusTreeInteractionSource.Pointer,
        pointerAnchor))
      {
        e.Handled = true;
      }
      return;
    }

    if (!point.Properties.IsLeftButtonPressed)
    {
      return;
    }

    Focus();
    var expandable = IsExpandable(view.Node);
    if (
      expandable &&
      point.Position.X <= global::FsusUI.Avalonia.FsusTokens.Space6Thickness.Left)
    {
      e.Handled = GestureToggleExpansion(
        view.Node.Key,
        FsusTreeInteractionSource.Pointer);
      return;
    }

    if (!selectedKeys.Contains(view.Node.Key))
    {
      ToggleSelection(view.Node.Key);
    }
    e.Handled = Activate(view.Node.Key, FsusTreeInteractionSource.Pointer);
  }

  private void RaiseSelectionChanged(IReadOnlyList<string> added, IReadOnlyList<string> removed)
  {
    if (added.Count == 0 && removed.Count == 0)
    {
      return;
    }

    SelectionChanged?.Invoke(this, new FsusTreeSelectionChangedEventArgs(
      added,
      removed,
      new HashSet<string>(selectedKeys, StringComparer.Ordinal)));
  }

  private void RaiseLazyLoadState(
    string key,
    FsusTreeLazyLoadState state,
    Exception? exception = null)
  {
    lazyLoadStates[key] = state;
    if (renderedRows.Count > 0 && renderedRows.ContainsKey(key))
    {
      RefreshNodePresentation(key);
    }
    else
    {
      RefreshRows();
    }
    SyncState();
    LazyLoadStateChanged?.Invoke(this, new FsusTreeLazyLoadEventArgs(key, state, exception));
  }

  private void SyncPresentationSubscriptions()
  {
    try
    {
      nodesByKey.Clear();
      hasDuplicateNodeKeys = false;
      CollectNodes(Nodes, currentPresentationNodes, nodesByKey, ref hasDuplicateNodeKeys);
      foreach (var node in presentationSubscriptions)
      {
        if (!currentPresentationNodes.Contains(node))
          removedPresentationNodes.Add(node);
      }
      foreach (var node in removedPresentationNodes)
      {
        node.PresentationInvalidated -= nodePresentationHandler;
        presentationSubscriptions.Remove(node);
      }
      foreach (var node in currentPresentationNodes)
      {
        if (presentationSubscriptions.Add(node))
          node.PresentationInvalidated += nodePresentationHandler;
      }
    }
    finally
    {
      currentPresentationNodes.Clear();
      removedPresentationNodes.Clear();
    }
  }

  private static void CollectNodes(
    Collection<FsusTreeNode> nodes,
    HashSet<FsusTreeNode> destination,
    Dictionary<string, FsusTreeNode> keyIndex,
    ref bool duplicateKeys)
  {
    for (var index = 0; index < nodes.Count; index++)
    {
      var node = nodes[index];
      if (!destination.Add(node))
      {
        continue;
      }

      if (!keyIndex.TryAdd(node.Key, node))
      {
        duplicateKeys = true;
      }
      CollectNodes(node.Children, destination, keyIndex, ref duplicateKeys);
    }
  }

  private void RefreshSubscribedNodePresentation(FsusTreeNode node)
  {
    if (!presentationSubscriptions.Contains(node))
    {
      return;
    }

    RefreshNodePresentation(node.Key);
    SyncState();
  }

  private sealed class NodePresentationSubscription(FsusTree tree)
  {
    // Caller-owned nodes may outlive the control, including while it is detached.
    private readonly WeakReference<FsusTree> owner = new(tree);

    public void OnInvalidated(object? sender, EventArgs e)
    {
      if (sender is not FsusTreeNode node)
      {
        return;
      }

      if (Dispatcher.UIThread.CheckAccess())
      {
        Deliver(node);
      }
      else
      {
        Dispatcher.UIThread.Post(() => Deliver(node));
      }
    }

    private void Deliver(FsusTreeNode node)
    {
      if (owner.TryGetTarget(out var tree))
      {
        tree.RefreshSubscribedNodePresentation(node);
      }
      else
      {
        node.PresentationInvalidated -= OnInvalidated;
      }
    }
  }

  private FsusTreeNode? FindNode(IEnumerable<FsusTreeNode> nodes, string key)
  {
    foreach (var node in nodes)
    {
      if (node.Key == key)
      {
        return node;
      }

      var child = FindNode(node.Children, key);
      if (child is not null)
      {
        return child;
      }
    }

    return null;
  }

  private void AddVisibleNodes(IReadOnlyList<FsusTreeNode> nodes, int level)
  {
    for (var index = 0; index < nodes.Count; index++)
    {
      var node = nodes[index];
      flattenedNodes.Add(new FsusTreeNodeView(node, level, index + 1, nodes.Count));
      if (expandedKeys.Contains(node.Key))
      {
        AddVisibleNodes(node.Children, level + 1);
      }
    }
  }

  private void AddFilteredNodes(IReadOnlyList<FsusTreeNode> nodes, int level)
  {
    foreach (var node in nodes)
    {
      if (Filter?.Invoke(node) == true)
      {
        flattenedNodes.Add(new FsusTreeNodeView(node, level, flattenedNodes.Count + 1, flattenedNodes.Count + 1));
      }

      AddFilteredNodes(node.Children, level + 1);
    }
  }

  private bool treeStateInitialized;
  private bool lastTreeCheckable;
  private bool lastTreeMultiple;
  private bool lastTreeEmpty;
  private string? lastTreeAutoName;
  private int lastTreeNodeCount = -1;
  private int lastTreeSelectedCount = -1;

  protected virtual void SyncState()
  {
    var checkable = Checkable;
    var multiple = SelectionMode == FsusTreeSelectionMode.Multiple;
    var nodeCount = flattenedNodes.Count;
    var empty = nodeCount == 0;
    if (!treeStateInitialized || lastTreeCheckable != checkable)
    {
      lastTreeCheckable = checkable;
      FsusComponentClasses.Ensure(this, "fsus-checkable", checkable);
    }
    if (!treeStateInitialized || lastTreeMultiple != multiple)
    {
      lastTreeMultiple = multiple;
      FsusComponentClasses.Ensure(this, "fsus-multiple", multiple);
    }
    if (!treeStateInitialized || lastTreeEmpty != empty)
    {
      lastTreeEmpty = empty;
      FsusComponentClasses.Ensure(this, "fsus-empty", empty);
    }
    var name = FsusComponentClasses.ResolveName(AccessibleName, FocusedKey);
    if (!treeStateInitialized || !string.Equals(lastTreeAutoName, name, StringComparison.Ordinal))
    {
      lastTreeAutoName = name;
      AutomationProperties.SetName(this, name);
    }
    var selCount = selectedKeys.Count;
    if (!treeStateInitialized || lastTreeNodeCount != nodeCount || lastTreeSelectedCount != selCount)
    {
      lastTreeNodeCount = nodeCount;
      lastTreeSelectedCount = selCount;
      AutomationProperties.SetItemStatus(
        this,
        $"{nodeCount.ToString(CultureInfo.InvariantCulture)} nodes, {selCount.ToString(CultureInfo.InvariantCulture)} selected");
    }
    treeStateInitialized = true;
  }
}
