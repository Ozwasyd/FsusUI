using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Input;
using System.Buffers;
using System.Collections.ObjectModel;
using System.Globalization;
using System.Runtime.InteropServices;

namespace FsusUI.Avalonia.Controls;

public enum FsusDataTableState
{
  Ready,
  Loading,
  Error,
}

public enum FsusSortDirection
{
  None,
  Ascending,
  Descending,
}

public enum FsusDataTableFixedColumn
{
  None,
  Left,
  Right,
}

public sealed record FsusDataTableCellAddress(int RowIndex, int ColumnIndex);

public sealed record FsusDataTableCellContext(
  FsusDataTableRow Row,
  FsusDataTableColumn Column,
  object? Value,
  int RowIndex,
  int ColumnIndex);

public sealed record FsusDataTableRowState(
  string Key,
  bool Selected,
  bool Expanded,
  int RowIndex,
  int RowCount);

public sealed record FsusDataTableColumnState(
  string Key,
  bool Sortable,
  FsusSortDirection SortDirection,
  string SortDirectionName,
  int ColumnIndex,
  int ColumnCount);

public sealed record FsusDataTableVirtualizationBudget(
  int RetainedCellControls,
  double FirstLayoutMs,
  double AllocationsKb);

public sealed record FsusDataTableBudgetResult(
  int RowCount,
  int ColumnCount,
  int EstimatedRetainedCellControls,
  FsusDataTableVirtualizationBudget Budget)
{
  public bool WithinBudget => EstimatedRetainedCellControls <= Budget.RetainedCellControls;

  public override string ToString() =>
    string.Create(
      CultureInfo.InvariantCulture,
      $"rows={RowCount}, columns={ColumnCount}, retained={EstimatedRetainedCellControls}/{Budget.RetainedCellControls}");
}

public static class FsusDataTableBudgets
{
  public static int[] StandardRowFixtureSizes => [1000, 10_000, 100_000];
  public static int[] StandardColumnFixtureSizes => [8, 24, 80];
  public static FsusDataTableVirtualizationBudget DefaultVirtualizationBudget { get; } = new(
    RetainedCellControls: 720,
    FirstLayoutMs: 9d,
    AllocationsKb: 256d);
}

public sealed class FsusDataTableColumn
{
  public FsusDataTableColumn(string key, string header)
  {
    ArgumentException.ThrowIfNullOrWhiteSpace(key);
    Key = key;
    Header = header;
  }

  public string Key { get; }
  public string Header { get; set; }
  public bool Sortable { get; set; }
  public bool Resizable { get; set; } = true;
  public bool Reorderable { get; set; } = true;
  public double Width { get; set; } = 120d;
  public FsusDataTableFixedColumn Fixed { get; set; }
  public Func<FsusDataTableColumn, object?>? HeaderRenderer { get; set; }
  public Func<FsusDataTableCellContext, object?>? CellRenderer { get; set; }

  public object? RenderHeader() => HeaderRenderer?.Invoke(this) ?? Header;
}

public sealed class FsusDataTableRow
{
  private readonly Dictionary<string, object?> backingValues;

  private FsusDataTableRow(string key, Dictionary<string, object?> backingValues)
  {
    ArgumentException.ThrowIfNullOrWhiteSpace(key);
    Key = key;
    this.backingValues = backingValues;
    Values = new ReadOnlyDictionary<string, object?>(backingValues);
  }

  public string Key { get; }
  public IReadOnlyDictionary<string, object?> Values { get; }

  public static FsusDataTableRow From(string key, IReadOnlyDictionary<string, object?> values) =>
    new(key, new Dictionary<string, object?>(values));

  public object? GetValue(string columnKey) =>
    backingValues.TryGetValue(columnKey, out var value) ? value : null;

  public string GetString(string columnKey) =>
    Convert.ToString(GetValue(columnKey), CultureInfo.InvariantCulture) ?? string.Empty;
}

public class FsusTable : ContentControl
{
  public FsusTable()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-table");
    Focusable = true;
    SyncTableAutomation("ready", "0 rows, 0 columns");
  }

  public string? AccessibleName { get; set; }
  public Collection<FsusDataTableColumn> Columns { get; } = [];

  protected void SyncTableAutomation(string stateName, string status)
  {
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(AccessibleName, stateName));
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.DataGrid);
    AutomationProperties.SetItemStatus(this, status);
  }
}

public class FsusDataTable : FsusTable
{
  private static readonly string[] StateClasses =
  [
    "fsus-ready",
    "fsus-empty",
    "fsus-loading",
    "fsus-error",
  ];

  private readonly IndexedRowCollection rows;
  private readonly List<FsusDataTableRow> viewRows = [];
  private readonly List<FsusDataTableRow> visibleRows = [];
  private readonly List<FsusDataTableColumn> visibleColumns = [];
  private readonly ReadOnlyCollection<FsusDataTableRow> viewRowsReadOnly;
  private readonly ReadOnlyCollection<FsusDataTableRow> visibleRowsReadOnly;
  private readonly ReadOnlyCollection<FsusDataTableColumn> visibleColumnsReadOnly;
  private readonly Dictionary<string, int> viewRowIndexByKey = new(StringComparer.Ordinal);
  private bool viewRowIndexDirty;
  private readonly HashSet<string> selectedRowKeys = new(StringComparer.Ordinal);
  private readonly HashSet<string> expandedRowKeys = new(StringComparer.Ordinal);
  private int virtualizedRowStartIndex;
  private int virtualizedColumnStartIndex;
  private FsusDataTableState state = FsusDataTableState.Ready;
  private bool dataTableStateInitialized;
  private string? lastDataTableStateName;
  private bool lastDataTableRowVirt;
  private bool lastDataTableColVirt;
  private bool lastDataTableHasSelection;
  private int lastDataTableRowCount = -1;
  private int lastDataTableColCount = -1;
  private int lastDataTableFocusedRow = -1;
  private int lastDataTableFocusedCol = -1;
  private string? lastDataTableAccessibleName;
  private long lastViewRowsVersion = -1;
  private bool lastViewHadNoFilter;
  private string? lastAppliedSortColumnKey;
  private FsusSortDirection lastAppliedSortDirection = FsusSortDirection.None;
  private string? lastSortCultureName;
  private FsusTableSortSummary lastSortSummary;

  public FsusDataTable()
  {
    rows = new IndexedRowCollection();
    viewRowsReadOnly = viewRows.AsReadOnly();
    visibleRowsReadOnly = visibleRows.AsReadOnly();
    visibleColumnsReadOnly = visibleColumns.AsReadOnly();
    FsusComponentClasses.SetBaseClasses(this, "fsus-data-table");
    SyncState();
  }

  public Collection<FsusDataTableRow> Rows => rows;
  public Func<FsusDataTableRow, bool>? Filter { get; set; }
  public string? SortColumnKey { get; private set; }
  public FsusSortDirection SortDirection { get; private set; } = FsusSortDirection.None;
  public string LoadingText { get; set; } = "Loading rows";
  public string EmptyText { get; set; } = "No rows";
  public string ErrorText { get; set; } = "Unable to load rows";
  public string? ErrorMessage { get; set; }
  public int VirtualizationThreshold { get; set; } = 250;
  public int VisibleRowLimit { get; set; } = 40;
  public int VisibleColumnLimit { get; set; } = 12;
  public FsusDataTableVirtualizationBudget VirtualizationBudget { get; set; } =
    FsusDataTableBudgets.DefaultVirtualizationBudget;
  public FsusDataTableCellAddress FocusedCell { get; private set; } = new(0, 0);

  public FsusDataTableState State
  {
    get => state;
    set
    {
      state = value;
      SyncState();
    }
  }

  public IReadOnlyList<FsusDataTableRow> ViewRows => viewRowsReadOnly;
  public IReadOnlyList<FsusDataTableRow> VisibleRows => visibleRowsReadOnly;
  public IReadOnlyList<FsusDataTableColumn> VisibleColumns => visibleColumnsReadOnly;
  public IReadOnlySet<string> SelectedRowKeys => selectedRowKeys;
  public IReadOnlySet<string> ExpandedRowKeys => expandedRowKeys;
  public IReadOnlyList<FsusDataTableColumn> FixedLeftColumns => FilterColumnsByFixed(FsusDataTableFixedColumn.Left);
  public IReadOnlyList<FsusDataTableColumn> FixedRightColumns => FilterColumnsByFixed(FsusDataTableFixedColumn.Right);
  public IReadOnlyList<FsusDataTableColumn> FixedColumns => FilterNonNoneFixedColumns();
  public bool IsRowVirtualized => viewRows.Count > VirtualizationThreshold;
  public bool IsColumnVirtualized => Columns.Count > VisibleColumnLimit;
  public int VirtualizedRowStartIndex => virtualizedRowStartIndex;
  public int VirtualizedColumnStartIndex => virtualizedColumnStartIndex;
  public int EstimatedRetainedCellControls =>
    (visibleRows.Count * visibleColumns.Count) +
    (visibleRows.Count * CountFixedColumns()) +
    visibleColumns.Count +
    16;
  public string DisplayText =>
    State switch
    {
      FsusDataTableState.Loading => LoadingText,
      FsusDataTableState.Error => string.IsNullOrWhiteSpace(ErrorMessage) ? ErrorText : ErrorMessage!,
      _ when viewRows.Count == 0 => EmptyText,
      _ => string.Empty,
    };
  public string FocusedCellStatus =>
    viewRows.Count == 0 || Columns.Count == 0
      ? "no cells"
      : $"row {(FocusedCell.RowIndex + 1).ToString(CultureInfo.InvariantCulture)} of {viewRows.Count.ToString(CultureInfo.InvariantCulture)}, column {(FocusedCell.ColumnIndex + 1).ToString(CultureInfo.InvariantCulture)} of {Columns.Count.ToString(CultureInfo.InvariantCulture)}";

  private const int ParallelFilterThreshold = 16384;

  public void RefreshView()
  {
    var sourceSpan = rows.AsSpan();
    var count = sourceSpan.Length;
    viewRows.Clear();
    if (viewRows.Capacity < count)
    {
      viewRows.Capacity = count;
    }
    var filter = Filter;
    if (filter is null)
    {
      if (count > 0)
      {
        CollectionsMarshal.SetCount(viewRows, count);
        sourceSpan.CopyTo(CollectionsMarshal.AsSpan(viewRows));
      }
    }
    else if (count >= ParallelFilterThreshold && Environment.ProcessorCount > 1)
    {
      var backingList = rows.BackingList;
      var mask = ArrayPool<byte>.Shared.Rent(count);
      try
      {
        var partitions = Math.Clamp(Environment.ProcessorCount, 2, 16);
        var chunkSize = (count + partitions - 1) / partitions;
        Parallel.For(0, partitions, p =>
        {
          var start = p * chunkSize;
          var end = Math.Min(count, start + chunkSize);
          for (var i = start; i < end; i += 1)
          {
            mask[i] = filter(backingList[i]) ? (byte)1 : (byte)0;
          }
        });
        for (var i = 0; i < count; i += 1)
        {
          if (mask[i] != 0)
          {
            viewRows.Add(backingList[i]);
          }
        }
      }
      finally
      {
        ArrayPool<byte>.Shared.Return(mask);
      }
    }
    else
    {
      for (var i = 0; i < count; i += 1)
      {
        var row = sourceSpan[i];
        if (filter(row))
        {
          viewRows.Add(row);
        }
      }
    }

    ApplySortInPlace();
    lastViewRowsVersion = rows.Version;
    lastViewHadNoFilter = filter is null;
    lastAppliedSortColumnKey = SortDirection == FsusSortDirection.None ? null : SortColumnKey;
    lastAppliedSortDirection = SortDirection;
    viewRowIndexDirty = true;
    ClampFocus();
    ClampVirtualizedStarts();
    RebuildVisibleWindows();
    SyncState();
  }

  public bool SortBy(string columnKey, FsusSortDirection direction)
  {
    FsusDataTableColumn? column = null;
    for (var i = 0; i < Columns.Count; i += 1)
    {
      if (Columns[i].Key == columnKey)
      {
        column = Columns[i];
        break;
      }
    }
    if (column is null || !column.Sortable)
    {
      return false;
    }

    SortColumnKey = direction == FsusSortDirection.None ? null : columnKey;
    SortDirection = direction;

    var cultureName = CultureInfo.CurrentCulture.Name;
    if (Filter is null &&
      lastViewHadNoFilter &&
      lastViewRowsVersion == rows.Version &&
      direction != FsusSortDirection.None &&
      lastAppliedSortColumnKey == columnKey &&
      lastAppliedSortDirection != FsusSortDirection.None &&
      string.Equals(lastSortCultureName, cultureName, StringComparison.Ordinal))
    {
      if (lastAppliedSortDirection != direction)
      {
        FsusTableRowSorter.ReversePreservingTies(viewRows, columnKey, ref lastSortSummary);
        lastAppliedSortDirection = direction;
        viewRowIndexDirty = true;
      }
      ClampFocus();
      ClampVirtualizedStarts();
      RebuildVisibleWindows();
      SyncState();
      return true;
    }

    RefreshView();
    return true;
  }

  public object? RenderCell(
    FsusDataTableRow row,
    FsusDataTableColumn column,
    int rowIndex,
    int columnIndex)
  {
    var value = row.GetValue(column.Key);
    return column.CellRenderer?.Invoke(new FsusDataTableCellContext(row, column, value, rowIndex, columnIndex)) ?? value;
  }

  public bool ToggleRowSelection(string rowKey)
  {
    if (!ContainsRowKey(rowKey))
    {
      return false;
    }

    if (!selectedRowKeys.Add(rowKey))
    {
      selectedRowKeys.Remove(rowKey);
    }

    SyncState();
    return true;
  }

  public bool ToggleRowExpansion(string rowKey)
  {
    if (!ContainsRowKey(rowKey))
    {
      return false;
    }

    if (!expandedRowKeys.Add(rowKey))
    {
      expandedRowKeys.Remove(rowKey);
    }

    SyncState();
    return true;
  }

  public bool IsRowSelected(string rowKey) => selectedRowKeys.Contains(rowKey);

  public FsusDataTableRowState GetRowState(string rowKey)
  {
    if (viewRowIndexDirty)
    {
      viewRowIndexByKey.Clear();
      for (var i = 0; i < viewRows.Count; i += 1)
      {
        viewRowIndexByKey.TryAdd(viewRows[i].Key, i);
      }
      viewRowIndexDirty = false;
    }
    var index = viewRowIndexByKey.TryGetValue(rowKey, out var cached) ? cached : -1;
    return new FsusDataTableRowState(
      rowKey,
      selectedRowKeys.Contains(rowKey),
      expandedRowKeys.Contains(rowKey),
      index < 0 ? 0 : index + 1,
      viewRows.Count);
  }

  public FsusDataTableColumnState GetColumnState(string columnKey)
  {
    FsusDataTableColumn? found = null;
    var foundIndex = -1;
    for (var i = 0; i < Columns.Count; i += 1)
    {
      if (Columns[i].Key == columnKey)
      {
        found = Columns[i];
        foundIndex = i;
        break;
      }
    }
    var direction = SortColumnKey == columnKey ? SortDirection : FsusSortDirection.None;
    var directionName = direction switch
    {
      FsusSortDirection.Ascending => "ascending",
      FsusSortDirection.Descending => "descending",
      _ => "none",
    };
    return new FsusDataTableColumnState(
      columnKey,
      found?.Sortable ?? false,
      direction,
      directionName,
      found is null ? 0 : foundIndex + 1,
      Columns.Count);
  }

  public void ScrollTo(int rowStartIndex, int columnStartIndex)
  {
    var nextRow = Math.Clamp(rowStartIndex, 0, Math.Max(0, viewRows.Count - Math.Max(1, VisibleRowLimit)));
    var nextCol = Math.Clamp(columnStartIndex, 0, Math.Max(0, Columns.Count - Math.Max(1, VisibleColumnLimit)));
    if (nextRow == virtualizedRowStartIndex && nextCol == virtualizedColumnStartIndex &&
      visibleRows.Count > 0)
    {
      return;
    }
    virtualizedRowStartIndex = nextRow;
    virtualizedColumnStartIndex = nextCol;
    RebuildVisibleWindows();
    SyncState();
  }

  public FsusDataTableBudgetResult EvaluateBudget(int rowCount, int columnCount) =>
    new(rowCount, columnCount, EstimatedRetainedCellControls, VirtualizationBudget);

  protected ValueTask<bool> HandleKeyAsync(Key key)
  {
    if (viewRows.Count == 0 || Columns.Count == 0)
    {
      return ValueTask.FromResult(false);
    }

    switch (key)
    {
      case Key.Right:
        FocusedCell = FocusedCell with { ColumnIndex = Math.Min(Columns.Count - 1, FocusedCell.ColumnIndex + 1) };
        break;
      case Key.Left:
        FocusedCell = FocusedCell with { ColumnIndex = Math.Max(0, FocusedCell.ColumnIndex - 1) };
        break;
      case Key.Down:
        FocusedCell = FocusedCell with { RowIndex = Math.Min(viewRows.Count - 1, FocusedCell.RowIndex + 1) };
        break;
      case Key.Up:
        FocusedCell = FocusedCell with { RowIndex = Math.Max(0, FocusedCell.RowIndex - 1) };
        break;
      case Key.Home:
        FocusedCell = FocusedCell with { ColumnIndex = 0 };
        break;
      case Key.End:
        FocusedCell = FocusedCell with { ColumnIndex = Columns.Count - 1 };
        break;
      case Key.Space:
        ToggleRowSelection(viewRows[FocusedCell.RowIndex].Key);
        break;
      case Key.Enter:
        ToggleRowExpansion(viewRows[FocusedCell.RowIndex].Key);
        break;
      default:
        return ValueTask.FromResult(false);
    }

    EnsureFocusedCellVisible();
    RebuildVisibleWindows();
    SyncState();
    return ValueTask.FromResult(true);
  }

  private bool ContainsRowKey(string rowKey) => rows.ContainsKey(rowKey);

  private sealed class IndexedRowCollection : Collection<FsusDataTableRow>
  {
    private readonly List<FsusDataTableRow> backingList;
    private readonly Dictionary<string, int> keyCounts = new(StringComparer.Ordinal);

    public IndexedRowCollection()
      : this([])
    {
    }

    private IndexedRowCollection(List<FsusDataTableRow> backing)
      : base(backing)
    {
      backingList = backing;
    }

    public List<FsusDataTableRow> BackingList => backingList;

    public long Version { get; private set; }

    public ReadOnlySpan<FsusDataTableRow> AsSpan() => CollectionsMarshal.AsSpan(backingList);

    public bool ContainsKey(string key) => keyCounts.ContainsKey(key);

    protected override void InsertItem(int index, FsusDataTableRow item)
    {
      base.InsertItem(index, item);
      Version++;
      if (item is not null)
      {
        keyCounts[item.Key] = keyCounts.GetValueOrDefault(item.Key) + 1;
      }
    }

    protected override void RemoveItem(int index)
    {
      var existing = this[index];
      base.RemoveItem(index);
      Version++;
      Decrement(existing.Key);
    }

    protected override void SetItem(int index, FsusDataTableRow item)
    {
      var existing = this[index];
      base.SetItem(index, item);
      Version++;
      Decrement(existing.Key);
      if (item is not null)
      {
        keyCounts[item.Key] = keyCounts.GetValueOrDefault(item.Key) + 1;
      }
    }

    protected override void ClearItems()
    {
      base.ClearItems();
      Version++;
      keyCounts.Clear();
    }

    private void Decrement(string key)
    {
      if (keyCounts.TryGetValue(key, out var count))
      {
        if (count <= 1) keyCounts.Remove(key);
        else keyCounts[key] = count - 1;
      }
    }
  }

  private FsusDataTableColumn[] FilterColumnsByFixed(FsusDataTableFixedColumn fixedKind)
  {
    var count = 0;
    var cols = Columns;
    for (var i = 0; i < cols.Count; i += 1)
    {
      if (cols[i].Fixed == fixedKind)
      {
        count += 1;
      }
    }
    if (count == 0)
    {
      return [];
    }
    var result = new FsusDataTableColumn[count];
    var write = 0;
    for (var i = 0; i < cols.Count; i += 1)
    {
      if (cols[i].Fixed == fixedKind)
      {
        result[write++] = cols[i];
      }
    }
    return result;
  }

  private FsusDataTableColumn[] FilterNonNoneFixedColumns()
  {
    var count = 0;
    var cols = Columns;
    for (var i = 0; i < cols.Count; i += 1)
    {
      if (cols[i].Fixed != FsusDataTableFixedColumn.None)
      {
        count += 1;
      }
    }
    if (count == 0)
    {
      return [];
    }
    var result = new FsusDataTableColumn[count];
    var write = 0;
    for (var i = 0; i < cols.Count; i += 1)
    {
      if (cols[i].Fixed != FsusDataTableFixedColumn.None)
      {
        result[write++] = cols[i];
      }
    }
    return result;
  }

  private int CountFixedColumns()
  {
    var count = 0;
    for (var i = 0; i < Columns.Count; i += 1)
    {
      if (Columns[i].Fixed != FsusDataTableFixedColumn.None)
      {
        count += 1;
      }
    }
    return count;
  }

  private void ApplySortInPlace()
  {
    var count = viewRows.Count;
    if (count <= 1 || SortDirection == FsusSortDirection.None || string.IsNullOrWhiteSpace(SortColumnKey))
    {
      lastSortSummary = default;
      lastSortCultureName = CultureInfo.CurrentCulture.Name;
      return;
    }

    lastSortSummary = FsusTableRowSorter.SortStable(
      viewRows,
      SortColumnKey!,
      SortDirection);
    lastSortCultureName = CultureInfo.CurrentCulture.Name;
  }

  private void ClampFocus()
  {
    FocusedCell = new FsusDataTableCellAddress(
      Math.Clamp(FocusedCell.RowIndex, 0, Math.Max(0, viewRows.Count - 1)),
      Math.Clamp(FocusedCell.ColumnIndex, 0, Math.Max(0, Columns.Count - 1)));
  }

  private void EnsureFocusedCellVisible()
  {
    if (FocusedCell.RowIndex < virtualizedRowStartIndex)
    {
      virtualizedRowStartIndex = FocusedCell.RowIndex;
    }
    else if (FocusedCell.RowIndex >= virtualizedRowStartIndex + Math.Max(1, VisibleRowLimit))
    {
      virtualizedRowStartIndex = FocusedCell.RowIndex - Math.Max(1, VisibleRowLimit) + 1;
    }

    if (FocusedCell.ColumnIndex < virtualizedColumnStartIndex)
    {
      virtualizedColumnStartIndex = FocusedCell.ColumnIndex;
    }
    else if (FocusedCell.ColumnIndex >= virtualizedColumnStartIndex + Math.Max(1, VisibleColumnLimit))
    {
      virtualizedColumnStartIndex = FocusedCell.ColumnIndex - Math.Max(1, VisibleColumnLimit) + 1;
    }

    ClampVirtualizedStarts();
  }

  private void ClampVirtualizedStarts()
  {
    virtualizedRowStartIndex = Math.Clamp(
      virtualizedRowStartIndex,
      0,
      Math.Max(0, viewRows.Count - Math.Max(1, VisibleRowLimit)));
    virtualizedColumnStartIndex = Math.Clamp(
      virtualizedColumnStartIndex,
      0,
      Math.Max(0, Columns.Count - Math.Max(1, VisibleColumnLimit)));
  }

  private void RebuildVisibleWindows()
  {
    visibleRows.Clear();
    visibleColumns.Clear();
    if (IsRowVirtualized)
    {
      var start = virtualizedRowStartIndex;
      var end = Math.Min(viewRows.Count, start + Math.Max(1, VisibleRowLimit));
      for (var i = start; i < end; i += 1)
      {
        visibleRows.Add(viewRows[i]);
      }
    }
    else
    {
      visibleRows.AddRange(viewRows);
    }

    if (IsColumnVirtualized)
    {
      var start = virtualizedColumnStartIndex;
      var end = Math.Min(Columns.Count, start + Math.Max(1, VisibleColumnLimit));
      for (var i = start; i < end; i += 1)
      {
        visibleColumns.Add(Columns[i]);
      }
    }
    else
    {
      for (var i = 0; i < Columns.Count; i += 1)
      {
        visibleColumns.Add(Columns[i]);
      }
    }
  }

  private void SyncState()
  {
    var stateName = EffectiveStateName();
    var isRowVirt = IsRowVirtualized;
    var isColVirt = IsColumnVirtualized;
    var hasSel = selectedRowKeys.Count > 0;
    var rowCount = viewRows.Count;
    var colCount = Columns.Count;
    var focusedRow = FocusedCell.RowIndex;
    var focusedCol = FocusedCell.ColumnIndex;
    var accName = AccessibleName;

    if (dataTableStateInitialized &&
      string.Equals(lastDataTableStateName, stateName, StringComparison.Ordinal) &&
      lastDataTableRowVirt == isRowVirt &&
      lastDataTableColVirt == isColVirt &&
      lastDataTableHasSelection == hasSel &&
      lastDataTableRowCount == rowCount &&
      lastDataTableColCount == colCount &&
      lastDataTableFocusedRow == focusedRow &&
      lastDataTableFocusedCol == focusedCol &&
      string.Equals(lastDataTableAccessibleName, accName, StringComparison.Ordinal))
    {
      return;
    }

    if (!dataTableStateInitialized || !string.Equals(lastDataTableStateName, stateName, StringComparison.Ordinal))
    {
      var targetStateClass = stateName switch
      {
        "loading" => StateClasses[2],
        "error" => StateClasses[3],
        "empty" => StateClasses[1],
        _ => StateClasses[0],
      };
      for (var i = 0; i < StateClasses.Length; i += 1)
      {
        if (!ReferenceEquals(StateClasses[i], targetStateClass))
        {
          FsusComponentClasses.Ensure(this, StateClasses[i], false);
        }
      }
      FsusComponentClasses.Ensure(this, targetStateClass, true);
    }
    if (!dataTableStateInitialized || lastDataTableRowVirt != isRowVirt || lastDataTableColVirt != isColVirt)
    {
      FsusComponentClasses.Ensure(this, "fsus-virtualized", isRowVirt || isColVirt);
      FsusComponentClasses.Ensure(this, "fsus-row-virtualized", isRowVirt);
      FsusComponentClasses.Ensure(this, "fsus-column-virtualized", isColVirt);
    }
    if (!dataTableStateInitialized || lastDataTableHasSelection != hasSel)
    {
      FsusComponentClasses.Ensure(this, "fsus-has-selection", hasSel);
    }

    dataTableStateInitialized = true;
    lastDataTableStateName = stateName;
    lastDataTableRowVirt = isRowVirt;
    lastDataTableColVirt = isColVirt;
    lastDataTableHasSelection = hasSel;
    lastDataTableRowCount = rowCount;
    lastDataTableColCount = colCount;
    lastDataTableFocusedRow = focusedRow;
    lastDataTableFocusedCol = focusedCol;
    lastDataTableAccessibleName = accName;

    SyncTableAutomation(
      stateName,
      $"{stateName}, {rowCount.ToString(CultureInfo.InvariantCulture)} rows, {colCount.ToString(CultureInfo.InvariantCulture)} columns, cell {FocusedCellStatus}");
  }

  private string EffectiveStateName() =>
    State switch
    {
      FsusDataTableState.Loading => "loading",
      FsusDataTableState.Error => "error",
      _ when viewRows.Count == 0 => "empty",
      _ => "ready",
    };
}
