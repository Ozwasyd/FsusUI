using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Input;
using System.Buffers;
using System.Collections.ObjectModel;
using System.Globalization;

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
  private FsusDataTableRow(string key, IReadOnlyDictionary<string, object?> values)
  {
    ArgumentException.ThrowIfNullOrWhiteSpace(key);
    Key = key;
    Values = values;
  }

  public string Key { get; }
  public IReadOnlyDictionary<string, object?> Values { get; }

  public static FsusDataTableRow From(string key, IReadOnlyDictionary<string, object?> values) =>
    new(key, new ReadOnlyDictionary<string, object?>(new Dictionary<string, object?>(values)));

  public object? GetValue(string columnKey) =>
    Values.TryGetValue(columnKey, out var value) ? value : null;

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

  public void RefreshView()
  {
    viewRows.Clear();
    if (viewRows.Capacity < Rows.Count)
    {
      viewRows.Capacity = Rows.Count;
    }
    var filter = Filter;
    if (filter is null)
    {
      for (var i = 0; i < Rows.Count; i += 1)
      {
        viewRows.Add(Rows[i]);
      }
    }
    else
    {
      for (var i = 0; i < Rows.Count; i += 1)
      {
        var row = Rows[i];
        if (filter(row))
        {
          viewRows.Add(row);
        }
      }
    }

    ApplySortInPlace();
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
    virtualizedRowStartIndex = rowStartIndex;
    virtualizedColumnStartIndex = columnStartIndex;
    ClampVirtualizedStarts();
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
    private readonly Dictionary<string, int> keyCounts = new(StringComparer.Ordinal);

    public bool ContainsKey(string key) => keyCounts.ContainsKey(key);

    protected override void InsertItem(int index, FsusDataTableRow item)
    {
      base.InsertItem(index, item);
      if (item is not null)
      {
        keyCounts[item.Key] = keyCounts.GetValueOrDefault(item.Key) + 1;
      }
    }

    protected override void RemoveItem(int index)
    {
      var existing = this[index];
      base.RemoveItem(index);
      Decrement(existing.Key);
    }

    protected override void SetItem(int index, FsusDataTableRow item)
    {
      var existing = this[index];
      base.SetItem(index, item);
      Decrement(existing.Key);
      if (item is not null)
      {
        keyCounts[item.Key] = keyCounts.GetValueOrDefault(item.Key) + 1;
      }
    }

    protected override void ClearItems()
    {
      base.ClearItems();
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
      return;
    }

    var columnKey = SortColumnKey!;
    var keys = ArrayPool<object?>.Shared.Rent(count);
    try
    {
      var allInt = true;
      var allDouble = true;
      var allString = true;
      for (var i = 0; i < count; i += 1)
      {
        var value = viewRows[i].GetValue(columnKey);
        keys[i] = value;
        if (value is null)
        {
          continue;
        }
        if (allInt && value is not int) allInt = false;
        if (allDouble && value is not double) allDouble = false;
        if (allString && value is not string) allString = false;
      }

      if (allInt)
      {
        SortIntRowsStable(keys, count);
      }
      else if (allDouble)
      {
        SortDoubleRowsStable(keys, count);
      }
      else if (allString)
      {
        var pairs = ArrayPool<(string? Key, int Index, FsusDataTableRow Row)>.Shared.Rent(count);
        try
        {
          for (var i = 0; i < count; i += 1)
          {
            pairs[i] = ((string?)keys[i], i, viewRows[i]);
          }
          Array.Sort(pairs, 0, count, StringPairComparer.Instance);
          for (var i = 0; i < count; i += 1)
          {
            viewRows[i] = pairs[i].Row;
          }
        }
        finally
        {
          ArrayPool<(string? Key, int Index, FsusDataTableRow Row)>.Shared.Return(pairs, clearArray: true);
        }
      }
      else
      {
        var pairs = ArrayPool<(object? Key, int Index, FsusDataTableRow Row)>.Shared.Rent(count);
        try
        {
          for (var i = 0; i < count; i += 1)
          {
            pairs[i] = (keys[i], i, viewRows[i]);
          }
          Array.Sort(pairs, 0, count, ObjectPairComparer.Instance);
          for (var i = 0; i < count; i += 1)
          {
            viewRows[i] = pairs[i].Row;
          }
        }
        finally
        {
          ArrayPool<(object? Key, int Index, FsusDataTableRow Row)>.Shared.Return(pairs, clearArray: true);
        }
      }
    }
    finally
    {
      ArrayPool<object?>.Shared.Return(keys, clearArray: true);
    }

    if (SortDirection == FsusSortDirection.Descending)
    {
      viewRows.Reverse();
    }
  }

  private void SortIntRowsStable(object?[] keys, int count)
  {
    var nullCount = 0;
    for (var i = 0; i < count; i += 1)
    {
      if (keys[i] is null) nullCount += 1;
    }

    var nonNullCount = count - nullCount;
    if (nonNullCount <= 1)
    {
      if (nullCount > 0 && nonNullCount == 1)
      {
        var nonNullIdx = 0;
        while (keys[nonNullIdx] is null) nonNullIdx += 1;
        var row = viewRows[nonNullIdx];
        viewRows.RemoveAt(nonNullIdx);
        viewRows.Add(row);
      }
      return;
    }

    var srcKeys = ArrayPool<uint>.Shared.Rent(nonNullCount);
    var srcRows = ArrayPool<FsusDataTableRow>.Shared.Rent(nonNullCount);
    uint[]? dstKeys = null;
    FsusDataTableRow[]? dstRows = null;
    var nulls = nullCount > 0 ? new FsusDataTableRow[nullCount] : null;
    try
    {
      Span<int> hist = stackalloc int[4 * 256];
      var computeHist = nonNullCount >= 128;
      var ni = 0;
      var wi = 0;
      for (var i = 0; i < count; i += 1)
      {
        if (keys[i] is int v)
        {
          var k = unchecked((uint)v ^ 0x8000_0000u);
          srcKeys[wi] = k;
          srcRows[wi] = viewRows[i];
          if (computeHist)
          {
            hist[(int)(k & 0xFFu)] += 1;
            hist[256 + (int)((k >> 8) & 0xFFu)] += 1;
            hist[512 + (int)((k >> 16) & 0xFFu)] += 1;
            hist[768 + (int)((k >> 24) & 0xFFu)] += 1;
          }
          wi += 1;
        }
        else
        {
          nulls![ni++] = viewRows[i];
        }
      }

      if (!computeHist)
      {
        for (var i = 1; i < nonNullCount; i += 1)
        {
          var k = srcKeys[i];
          var r = srcRows[i];
          var j = i - 1;
          while (j >= 0 && srcKeys[j] > k)
          {
            srcKeys[j + 1] = srcKeys[j];
            srcRows[j + 1] = srcRows[j];
            j -= 1;
          }
          srcKeys[j + 1] = k;
          srcRows[j + 1] = r;
        }
      }
      else
      {
        dstKeys = ArrayPool<uint>.Shared.Rent(nonNullCount);
        dstRows = ArrayPool<FsusDataTableRow>.Shared.Rent(nonNullCount);
        for (var pass = 0; pass < 4; pass += 1)
        {
          var counts = hist.Slice(pass * 256, 256);
          var sum = 0;
          var skip = false;
          for (var b = 0; b < 256; b += 1)
          {
            var c = counts[b];
            if (c == nonNullCount)
            {
              skip = true;
              break;
            }
            counts[b] = sum;
            sum += c;
          }
          if (skip) continue;
          var shift = pass * 8;
          for (var i = 0; i < nonNullCount; i += 1)
          {
            var k = srcKeys[i];
            var pos = counts[(int)((k >> shift) & 0xFFu)]++;
            dstKeys[pos] = k;
            dstRows[pos] = srcRows[i];
          }
          (srcKeys, dstKeys) = (dstKeys, srcKeys);
          (srcRows, dstRows) = (dstRows, srcRows);
        }
      }

      var outIdx = 0;
      if (nulls is not null)
      {
        for (var i = 0; i < nulls.Length; i += 1) viewRows[outIdx++] = nulls[i];
      }
      for (var i = 0; i < nonNullCount; i += 1) viewRows[outIdx++] = srcRows[i];
    }
    finally
    {
      ArrayPool<uint>.Shared.Return(srcKeys);
      ArrayPool<FsusDataTableRow>.Shared.Return(srcRows, clearArray: true);
      if (dstKeys is not null) ArrayPool<uint>.Shared.Return(dstKeys);
      if (dstRows is not null) ArrayPool<FsusDataTableRow>.Shared.Return(dstRows, clearArray: true);
    }
  }

  private void SortDoubleRowsStable(object?[] keys, int count)
  {
    var nullCount = 0;
    var nanCount = 0;
    for (var i = 0; i < count; i += 1)
    {
      if (keys[i] is null) nullCount += 1;
      else if (double.IsNaN((double)keys[i]!)) nanCount += 1;
    }

    var numCount = count - nullCount - nanCount;
    var srcKeys = ArrayPool<ulong>.Shared.Rent(numCount);
    var srcRows = ArrayPool<FsusDataTableRow>.Shared.Rent(numCount);
    ulong[]? dstKeys = null;
    FsusDataTableRow[]? dstRows = null;
    var nulls = nullCount > 0 ? new FsusDataTableRow[nullCount] : null;
    var nans = nanCount > 0 ? new FsusDataTableRow[nanCount] : null;
    try
    {
      Span<int> hist = stackalloc int[8 * 256];
      var computeHist = numCount >= 128;
      var ni = 0;
      var nani = 0;
      var wi = 0;
      for (var i = 0; i < count; i += 1)
      {
        if (keys[i] is double d)
        {
          if (double.IsNaN(d))
          {
            nans![nani++] = viewRows[i];
          }
          else
          {
            var normalized = d == 0d ? 0d : d;
            var bits = BitConverter.DoubleToUInt64Bits(normalized);
            var k = (bits & 0x8000_0000_0000_0000UL) != 0
              ? ~bits
              : (bits ^ 0x8000_0000_0000_0000UL);
            srcKeys[wi] = k;
            srcRows[wi] = viewRows[i];
            if (computeHist)
            {
              hist[(int)(k & 0xFFUL)] += 1;
              hist[256 + (int)((k >> 8) & 0xFFUL)] += 1;
              hist[512 + (int)((k >> 16) & 0xFFUL)] += 1;
              hist[768 + (int)((k >> 24) & 0xFFUL)] += 1;
              hist[1024 + (int)((k >> 32) & 0xFFUL)] += 1;
              hist[1280 + (int)((k >> 40) & 0xFFUL)] += 1;
              hist[1536 + (int)((k >> 48) & 0xFFUL)] += 1;
              hist[1792 + (int)((k >> 56) & 0xFFUL)] += 1;
            }
            wi += 1;
          }
        }
        else
        {
          nulls![ni++] = viewRows[i];
        }
      }

      if (computeHist)
      {
        dstKeys = ArrayPool<ulong>.Shared.Rent(numCount);
        dstRows = ArrayPool<FsusDataTableRow>.Shared.Rent(numCount);
        for (var pass = 0; pass < 8; pass += 1)
        {
          var counts = hist.Slice(pass * 256, 256);
          var sum = 0;
          var skip = false;
          for (var b = 0; b < 256; b += 1)
          {
            var c = counts[b];
            if (c == numCount)
            {
              skip = true;
              break;
            }
            counts[b] = sum;
            sum += c;
          }
          if (skip) continue;
          var shift = pass * 8;
          for (var i = 0; i < numCount; i += 1)
          {
            var k = srcKeys[i];
            var pos = counts[(int)((k >> shift) & 0xFFUL)]++;
            dstKeys[pos] = k;
            dstRows[pos] = srcRows[i];
          }
          (srcKeys, dstKeys) = (dstKeys, srcKeys);
          (srcRows, dstRows) = (dstRows, srcRows);
        }
      }
      else
      {
        for (var i = 1; i < numCount; i += 1)
        {
          var k = srcKeys[i];
          var r = srcRows[i];
          var j = i - 1;
          while (j >= 0 && srcKeys[j] > k)
          {
            srcKeys[j + 1] = srcKeys[j];
            srcRows[j + 1] = srcRows[j];
            j -= 1;
          }
          srcKeys[j + 1] = k;
          srcRows[j + 1] = r;
        }
      }

      var outIdx = 0;
      if (nulls is not null)
      {
        for (var i = 0; i < nulls.Length; i += 1) viewRows[outIdx++] = nulls[i];
      }
      if (nans is not null)
      {
        for (var i = 0; i < nans.Length; i += 1) viewRows[outIdx++] = nans[i];
      }
      for (var i = 0; i < numCount; i += 1) viewRows[outIdx++] = srcRows[i];
    }
    finally
    {
      ArrayPool<ulong>.Shared.Return(srcKeys);
      ArrayPool<FsusDataTableRow>.Shared.Return(srcRows, clearArray: true);
      if (dstKeys is not null) ArrayPool<ulong>.Shared.Return(dstKeys);
      if (dstRows is not null) ArrayPool<FsusDataTableRow>.Shared.Return(dstRows, clearArray: true);
    }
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
    FsusComponentClasses.Ensure(this, "fsus-virtualized", IsRowVirtualized || IsColumnVirtualized);
    FsusComponentClasses.Ensure(this, "fsus-row-virtualized", IsRowVirtualized);
    FsusComponentClasses.Ensure(this, "fsus-column-virtualized", IsColumnVirtualized);
    FsusComponentClasses.Ensure(this, "fsus-has-selection", selectedRowKeys.Count > 0);
    SyncTableAutomation(
      stateName,
      $"{stateName}, {viewRows.Count.ToString(CultureInfo.InvariantCulture)} rows, {Columns.Count.ToString(CultureInfo.InvariantCulture)} columns, cell {FocusedCellStatus}");
  }

  private string EffectiveStateName() =>
    State switch
    {
      FsusDataTableState.Loading => "loading",
      FsusDataTableState.Error => "error",
      _ when viewRows.Count == 0 => "empty",
      _ => "ready",
    };

  private sealed class StringPairComparer : IComparer<(string? Key, int Index, FsusDataTableRow Row)>
  {
    public static StringPairComparer Instance { get; } = new();

    public int Compare((string? Key, int Index, FsusDataTableRow Row) a, (string? Key, int Index, FsusDataTableRow Row) b)
    {
      var cmp = string.Compare(a.Key, b.Key, StringComparison.CurrentCulture);
      return cmp != 0 ? cmp : a.Index.CompareTo(b.Index);
    }
  }

  private sealed class ObjectPairComparer : IComparer<(object? Key, int Index, FsusDataTableRow Row)>
  {
    public static ObjectPairComparer Instance { get; } = new();

    public int Compare((object? Key, int Index, FsusDataTableRow Row) a, (object? Key, int Index, FsusDataTableRow Row) b)
    {
      var cmp = FsusDataTableValueComparer.Instance.Compare(a.Key, b.Key);
      return cmp != 0 ? cmp : a.Index.CompareTo(b.Index);
    }
  }

  private sealed class FsusDataTableValueComparer : IComparer<object?>
  {
    public static FsusDataTableValueComparer Instance { get; } = new();

    public int Compare(object? x, object? y)
    {
      if (ReferenceEquals(x, y))
      {
        return 0;
      }

      if (x is null)
      {
        return -1;
      }

      if (y is null)
      {
        return 1;
      }

      if (x is int ix && y is int iy) return ix.CompareTo(iy);
      if (x is double dx && y is double dy) return dx.CompareTo(dy);
      if (x is long lx && y is long ly) return lx.CompareTo(ly);
      if (x is string sx && y is string sy) return string.Compare(sx, sy, StringComparison.CurrentCulture);

      if (x is IComparable comparable && x.GetType().IsInstanceOfType(y))
      {
        return comparable.CompareTo(y);
      }

      return string.Compare(
        Convert.ToString(x, CultureInfo.InvariantCulture),
        Convert.ToString(y, CultureInfo.InvariantCulture),
        StringComparison.Ordinal);
    }
  }
}
