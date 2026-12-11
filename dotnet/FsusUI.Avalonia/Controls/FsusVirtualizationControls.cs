using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Controls.Templates;
using Avalonia.Input;
using Avalonia.Threading;
using System.Collections.ObjectModel;
using System.Globalization;
using System.Runtime.InteropServices;

namespace FsusUI.Avalonia.Controls;

public sealed record FsusTableV2Budget(
  int RealizedRows,
  int RealizedColumns,
  int RealizedCells,
  double ScrollLatencyMs,
  double MemoryKb);

public sealed record FsusTableV2BudgetResult(
  int RealizedRowCount,
  int RealizedColumnCount,
  int RealizedCellCount,
  FsusTableV2Budget Budget)
{
  public bool WithinBudget =>
    RealizedRowCount <= Budget.RealizedRows &&
    RealizedColumnCount <= Budget.RealizedColumns &&
    RealizedCellCount <= Budget.RealizedCells;
}

public sealed record FsusTableV2RowsRendered(
  int StartIndex,
  int StopIndex,
  int VisibleStartIndex,
  int VisibleStopIndex);

public sealed record FsusTableV2ScrollPosition(double ScrollLeft, double ScrollTop);

public sealed record FsusTableV2RowExpansion(FsusDataTableRow Row, bool Expanded);

public sealed record FsusTableV2Sort(string Key, FsusSortDirection Order);

public sealed record FsusTableV2HeaderContext(
  IReadOnlyList<object?> Cells,
  IReadOnlyList<FsusDataTableColumn> Columns,
  int HeaderIndex);

public sealed record FsusTableV2HeaderCellContext(
  IReadOnlyList<FsusDataTableColumn> Columns,
  FsusDataTableColumn Column,
  int ColumnIndex,
  int HeaderIndex,
  IReadOnlyDictionary<string, object?> Style);

public sealed record FsusTableV2RowContext(
  IReadOnlyList<object?> Cells,
  IReadOnlyDictionary<string, object?> Style,
  IReadOnlyList<FsusDataTableColumn> Columns,
  int Depth,
  FsusDataTableRow RowData,
  int RowIndex,
  bool IsScrolling);

public class FsusAutoResizer : ContentControl
{
  public FsusAutoResizer()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-auto-resizer");
    SyncState();
  }

  public string? AccessibleName { get; set; }
  public bool DisableHeight { get; set; }
  public bool DisableWidth { get; set; }
  public Action<Size> OnResize { get; set; } = static _ => { };
  public Size Viewport { get; set; }

  public bool Resize(Size viewport)
  {
    var next = new Size(
      DisableWidth ? Viewport.Width : viewport.Width,
      DisableHeight ? Viewport.Height : viewport.Height);
    if (Viewport == next)
    {
      return false;
    }

    Viewport = next;
    SyncState();
    OnResize(next);
    return true;
  }

  protected override Size ArrangeOverride(Size finalSize)
  {
    var arranged = base.ArrangeOverride(finalSize);
    Resize(finalSize);
    return arranged;
  }

  private void SyncState()
  {
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(AccessibleName, Viewport));
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Group);
    AutomationProperties.SetItemStatus(
      this,
      $"{Viewport.Width.ToString(CultureInfo.InvariantCulture)} x {Viewport.Height.ToString(CultureInfo.InvariantCulture)}");
  }
}

public class FsusTableV2 : ContentControl
{
  public static readonly StyledProperty<double> HeaderHeightProperty =
    AvaloniaProperty.Register<FsusTableV2, double>(nameof(HeaderHeight), 50d);
  public static readonly StyledProperty<int> OverscanProperty =
    AvaloniaProperty.Register<FsusTableV2, int>(nameof(Overscan), 2);

  private readonly Dictionary<(int Row, int Column), FsusTableV2CellContainer> realizedCells = [];
  private readonly HashSet<(int Row, int Column)> desiredCellsScratch = [];
  private readonly List<KeyValuePair<(int Row, int Column), FsusTableV2CellContainer>> staleCellsScratch = [];
  private readonly List<(int Row, int Column)> missingCellsScratch = [];
  private readonly List<int> realizedRowsScratch = [];
  private readonly List<int> realizedColumnsScratch = [];
  private readonly List<int> fixedColumnsScratch = [];
  private readonly HashSet<int> axisIndicesSetScratch = [];
  private readonly Dictionary<int, double> rowMeasurementCache = [];
  private readonly Queue<int> rowMeasurementOrder = [];
  private readonly Queue<FsusTableV2CellContainer> cellPool = [];
  private readonly Dictionary<int, ContentControl> realizedRowPresenters = [];
  private readonly Dictionary<int, (int Version, double Top, double Height, double Width)> realizedRowPresenterMeta = [];
  private readonly Stack<ContentControl> rowPresenterPool = [];
  private readonly HashSet<int> desiredRowPresentersScratch = [];
  private readonly List<int> staleRowPresentersScratch = [];
  private readonly Dictionary<string, FsusDataTableRow> rowKeyIndex = new(StringComparer.Ordinal);
  private readonly List<FsusDataTableRow> dataList = [];
  private readonly List<FsusDataTableRow> fixedDataList = [];
  private readonly TrackedRowCollection data;
  private readonly TrackedRowCollection fixedData;
  private readonly TrackedCollection<FsusDataTableColumn> columns;
  private readonly TrackedCollection<double> headerHeights;
  private readonly IndexedKeyCollection expandedRowKeys = new();
  private readonly FsusVariableSizeIndex rowSizeIndex = new();
  private readonly Canvas cellHost = new();
  private readonly Canvas headerCellHost = new();
  private readonly Canvas rowContentHost = new();
  private readonly ContentControl emptyHost = new();
  private readonly ContentControl footerHost = new();
  private readonly Canvas headerHost = new();
  private readonly ContentControl overlayHost = new();
  private readonly Grid bodyViewport = new();
  private readonly Grid scrollContent = new();
  private readonly Grid rootGrid = new();
  private readonly ScrollViewer scrollViewer = new();
  private readonly List<int> loadedRowIndex = [];
  private Size viewport = new(960, 480);
  private int realizedRowStartIndex;
  private int realizedColumnStartIndex;
  private int realizedRowCount;
  private int realizedColumnCount;
  private int nextContainerId;
  private CancellationTokenSource? backgroundCancellation;
  private int backgroundVersion;
  private bool isApplyingScroll;
  private bool rowKeyIndexDirty = true;
  private int contentVersion = 1;
  private long dataMutationVersion;
  private long lastSortDataMutationVersion = -1;
  private string? lastSortColumnKey;
  private FsusSortDirection lastSortDirection = FsusSortDirection.None;
  private string? lastSortCultureName;
  private FsusTableSortSummary lastSortSummary;
  private int columnsVersion = 1;
  private int headerHeightsVersion = 1;
  private IDataTemplate? lastHeaderContentTemplate;
  private IDataTemplate? lastHeaderCellContentTemplate;
  private double lastHeaderHeight = double.NaN;
  private int lastHeaderHeightsVersion = -1;
  private int lastHeaderColumnsVersion = -1;
  private int lastHeaderColumnCount = -1;
  private double lastHeaderColumnWidth = double.NaN;
  private IDataTemplate? lastRowContentTemplate;
  private Func<FsusDataTableCellContext, object?>? lastDataGetter;
  private string? lastAutomationName;
  private string? lastAutomationAccessibleName;
  private int lastAutomationNameRowCount = -1;
  private string? lastAutomationStatus;
  private int lastStatusRowCount = -1;
  private int lastStatusColumnCount = -1;
  private int lastStatusRealizedCellCount = -1;

  public FsusTableV2()
  {
    data = new TrackedRowCollection(dataList, OnRowsMutated);
    fixedData = new TrackedRowCollection(fixedDataList, OnRowsMutated);
    columns = new TrackedCollection<FsusDataTableColumn>(OnColumnsMutated);
    headerHeights = new TrackedCollection<double>(() => headerHeightsVersion++);
    FsusComponentClasses.SetBaseClasses(this, "fsus-table-v2");
    Focusable = true;
    scrollContent.Children.Add(cellHost);
    scrollContent.Children.Add(rowContentHost);
    scrollViewer.Content = scrollContent;
    bodyViewport.Children.Add(scrollViewer);
    bodyViewport.Children.Add(emptyHost);
    bodyViewport.Children.Add(overlayHost);
    rootGrid.RowDefinitions.Add(new RowDefinition(GridLength.Auto));
    rootGrid.RowDefinitions.Add(new RowDefinition(new GridLength(1, GridUnitType.Star)));
    rootGrid.RowDefinitions.Add(new RowDefinition(GridLength.Auto));
    var headerLayer = new Grid();
    headerLayer.Children.Add(headerCellHost);
    headerLayer.Children.Add(headerHost);
    rootGrid.Children.Add(headerLayer);
    Grid.SetRow(bodyViewport, 1);
    rootGrid.Children.Add(bodyViewport);
    Grid.SetRow(footerHost, 2);
    rootGrid.Children.Add(footerHost);
    scrollViewer.ScrollChanged += (_, _) =>
    {
      if (isApplyingScroll)
      {
        return;
      }

      if (scrollViewer.Viewport.Width > 0 && scrollViewer.Viewport.Height > 0)
      {
        viewport = scrollViewer.Viewport;
        ViewportWidth = viewport.Width;
        ViewportHeight = viewport.Height;
      }
      EnsureRowSizeIndex();
      realizedRowStartIndex = ResolveRowStart(scrollViewer.Offset.Y);
      realizedColumnStartIndex = ResolveStart(scrollViewer.Offset.X, ColumnWidth, EffectiveColumnCount, realizedColumnCount);
      RefreshLayout(updateScrollViewer: false);
      NotifyScroll();
    };
    Content = rootGrid;
    SyncState();
  }

  public string? AccessibleName { get; set; }
  public Collection<FsusDataTableColumn> Columns => columns;
  public Collection<FsusDataTableRow> Data => data;
  public Collection<FsusDataTableRow> FixedData => fixedData;
  public Collection<string> DefaultExpandedRowKeys { get; } = [];
  public Collection<string> ExpandedRowKeys => expandedRowKeys;
  public double HeaderHeight
  {
    get => GetValue(HeaderHeightProperty);
    set => SetValue(HeaderHeightProperty, value);
  }
  public Collection<double> HeaderHeights => headerHeights;
  public string RowKey { get; set; } = "id";
  public string? ExpandColumnKey { get; set; }
  public int RowCount { get; set; }
  public int ColumnCount { get; set; }
  public double FooterHeight { get; set; }
  public double ViewportWidth { get; set; } = 960d;
  public double ViewportHeight { get; set; } = 480d;
  public double? ViewportMaxHeight { get; set; }
  public double RowHeight { get; set; } = 32d;
  public double? EstimatedRowHeight { get; set; }
  public double ColumnWidth { get; set; } = 120d;
  public int Overscan
  {
    get => GetValue(OverscanProperty);
    set => SetValue(OverscanProperty, value);
  }
  public int FrozenRowCount { get; set; }
  public int FrozenColumnCount { get; set; }
  public int ContainerPoolLimit { get; set; } = 1536;
  public int RetainedRowMeasurementLimit { get; set; } = 2048;
  public int LoadedRowIndexLimit { get; set; } = 4096;
  public Func<int, int, object?>? CellProvider { get; set; }
  public Func<FsusDataTableCellContext, object?>? DataGetter { get; set; }
  public IDataTemplate? CellTemplate { get; set; }
  public IDataTemplate? CellContent
  {
    get => CellTemplate;
    set => CellTemplate = value;
  }
  public IDataTemplate? EmptyContent { get; set; }
  public IDataTemplate? FooterContent { get; set; }
  public IDataTemplate? HeaderCellContent { get; set; }
  public IDataTemplate? HeaderContent { get; set; }
  public IDataTemplate? OverlayContent { get; set; }
  public IDataTemplate? RowContent { get; set; }
  public Action<double>? OnEndReached { get; set; }
  public Action<FsusTableV2Sort>? OnColumnSort { get; set; }
  public Action<IReadOnlyList<string>>? OnExpandedRowsChange { get; set; }
  public Action<FsusTableV2RowExpansion>? OnRowExpand { get; set; }
  public Action<FsusTableV2RowsRendered>? OnRowsRendered { get; set; }
  public Action<FsusTableV2ScrollPosition>? OnScroll { get; set; }
  public FsusTableV2Sort? SortBy { get; private set; }
  public FsusTableV2Sort? SortState { get; set; }
  public int FocusedRowIndex { get; private set; }
  public int FocusedColumnIndex { get; private set; }
  public FsusTableV2Budget VirtualizationBudget { get; set; } = new(
    RealizedRows: 64,
    RealizedColumns: 24,
    RealizedCells: 1536,
    ScrollLatencyMs: 10d,
    MemoryKb: 1024d);

  public bool IsVirtualized =>
    EffectiveRowCount > RealizedRowCount || EffectiveColumnCount > RealizedColumnCount;
  public int EffectiveRowCount =>
    FixedData.Count + (Data.Count > 0 ? Data.Count : RowCount);
  public int EffectiveColumnCount => Columns.Count > 0 ? Columns.Count : ColumnCount;
  public int RealizedRowStartIndex => realizedRowStartIndex;
  public int RealizedColumnStartIndex => realizedColumnStartIndex;
  public int RealizedRowCount => realizedRowCount;
  public int RealizedColumnCount => realizedColumnCount;
  public int RealizedCellCount => realizedCells.Count;
  public int RealizedVisualCount => cellHost.Children.Count;
  public int RecycledCellCount { get; private set; }
  public int CreatedCellCount { get; private set; }
  public int DiscardedCellCount { get; private set; }
  public int CellPoolCount => cellPool.Count;
  internal int HeaderContentPresenterCount =>
    headerCellHost.Children.Count + headerHost.Children.Count;
  internal int RowContentPresenterCount => rowContentHost.Children.Count;
  internal bool IsEmptyContentVisible => emptyHost.IsVisible;
  internal bool IsFooterContentVisible => footerHost.IsVisible;
  internal bool IsOverlayContentVisible => overlayHost.IsVisible;
  public int RetainedRowMeasurementCount => rowMeasurementCache.Count;
  public int AutomationUpdateCount { get; private set; }
  public bool LastBackgroundCanceled { get; private set; }
  public int BackgroundVersion => backgroundVersion;
  public Canvas VisualHost => cellHost;
  public ScrollViewer ScrollHost => scrollViewer;
  public IReadOnlyCollection<FsusTableV2CellContainer> RealizedCells => realizedCells.Values;
  public IReadOnlyList<int> LoadedRowIndex => loadedRowIndex;
  public string FocusedCellStatus =>
    $"row {(FocusedRowIndex + 1).ToString(CultureInfo.InvariantCulture)} of {EffectiveRowCount.ToString(CultureInfo.InvariantCulture)}, column {(FocusedColumnIndex + 1).ToString(CultureInfo.InvariantCulture)} of {EffectiveColumnCount.ToString(CultureInfo.InvariantCulture)}";

  public void AttachResizer(FsusAutoResizer resizer)
  {
    ArgumentNullException.ThrowIfNull(resizer);
    viewport = resizer.Viewport.Width <= 0 || resizer.Viewport.Height <= 0
      ? viewport
      : resizer.Viewport;
    ViewportWidth = viewport.Width;
    ViewportHeight = viewport.Height;
    scrollViewer.Width = viewport.Width;
    scrollViewer.Height = viewport.Height;
  }

  public void RefreshLayout() => RefreshLayout(updateScrollViewer: true);

  private void RefreshLayout(bool updateScrollViewer)
  {
    viewport = new Size(
      Math.Max(1d, ViewportWidth),
      Math.Max(1d, Math.Min(ViewportHeight, ViewportMaxHeight ?? double.PositiveInfinity)));
    if (scrollViewer.Width != viewport.Width) scrollViewer.Width = viewport.Width;
    if (scrollViewer.Height != viewport.Height) scrollViewer.Height = viewport.Height;
    var rowCount = EffectiveRowCount;
    var columnCount = EffectiveColumnCount;
    EnsureRowSizeIndex();
    realizedRowCount = Math.Min(
      rowCount,
      ResolveVisibleRowCount(rowCount));
    realizedColumnCount = Math.Min(
      columnCount,
      Math.Max(1, (int)Math.Ceiling(viewport.Width / Math.Max(1d, ColumnWidth)) + Math.Max(0, Overscan)));
    ClampStarts();
    ResolveAxisIndices(
      realizedRowsScratch,
      realizedRowStartIndex,
      realizedRowCount,
      rowCount,
      FrozenRowCount,
      fixedDataList.Count,
      null);
    fixedColumnsScratch.Clear();
    for (var colIndex = 0; colIndex < Columns.Count; colIndex += 1)
    {
      if (Columns[colIndex].Fixed != FsusDataTableFixedColumn.None)
      {
        fixedColumnsScratch.Add(colIndex);
      }
    }
    ResolveAxisIndices(
      realizedColumnsScratch,
      realizedColumnStartIndex,
      realizedColumnCount,
      columnCount,
      FrozenColumnCount,
      0,
      fixedColumnsScratch.Count > 0 ? fixedColumnsScratch : null);

    var rows = realizedRowsScratch;
    var colIndices = realizedColumnsScratch;

    desiredCellsScratch.Clear();
    for (var ri = 0; ri < rows.Count; ri += 1)
    {
      var r = rows[ri];
      for (var ci = 0; ci < colIndices.Count; ci += 1)
      {
        desiredCellsScratch.Add((r, colIndices[ci]));
      }
    }

    staleCellsScratch.Clear();
    foreach (var pair in realizedCells)
    {
      if (!desiredCellsScratch.Contains(pair.Key))
      {
        staleCellsScratch.Add(pair);
      }
    }
    missingCellsScratch.Clear();
    foreach (var key in desiredCellsScratch)
    {
      if (!realizedCells.ContainsKey(key))
      {
        missingCellsScratch.Add(key);
      }
    }

    var reboundCount = Math.Min(staleCellsScratch.Count, missingCellsScratch.Count);
    for (var position = 0; position < reboundCount; position++)
    {
      var stale = staleCellsScratch[position];
      realizedCells.Remove(stale.Key);
      realizedCells[missingCellsScratch[position]] = stale.Value;
      RecycledCellCount++;
    }
    for (var position = reboundCount; position < staleCellsScratch.Count; position++)
    {
      var stale = staleCellsScratch[position];
      realizedCells.Remove(stale.Key);
      cellHost.Children.Remove(stale.Value);
      RecycleCell(stale.Value);
    }
    for (var position = reboundCount; position < missingCellsScratch.Count; position++)
    {
      var container = AcquireCell();
      realizedCells[missingCellsScratch[position]] = container;
      cellHost.Children.Add(container);
    }

    if (!ReferenceEquals(lastDataGetter, DataGetter))
    {
      lastDataGetter = DataGetter;
      contentVersion++;
    }

    var effectiveColumnWidth = Math.Max(1d, ColumnWidth);
    var cellProvider = CellProvider;
    var dataGetter = DataGetter;
    var cellTemplate = CellTemplate;
    var canCacheCellBindings = cellProvider is null && (dataGetter is null || !updateScrollViewer);
    var colCount = Columns.Count;

    for (var ri = 0; ri < rows.Count; ri += 1)
    {
      var rowIndex = rows[ri];
      var sourceRow = ResolveSourceRow(rowIndex);
      var dataRow = ResolveDataRow(sourceRow);
      var rowOffset = ResolveRowOffset(rowIndex);
      var rowHeight = ResolveRowHeight(rowIndex);

      for (var ci = 0; ci < colIndices.Count; ci += 1)
      {
        var colIndex = colIndices[ci];
        var container = realizedCells[(rowIndex, colIndex)];
        var column = colIndex < colCount ? Columns[colIndex] : null;
        var bindVersion = canCacheCellBindings && (column?.CellRenderer is null || !updateScrollViewer)
          ? contentVersion
          : -1;
        if (!container.IsBoundTo(rowIndex, colIndex, bindVersion, cellTemplate, ColumnWidth, rowHeight))
        {
          var content = cellProvider?.Invoke(sourceRow, colIndex) ??
            (dataRow is not null && column is not null
              ? ResolveCellContent(dataRow, column, sourceRow, colIndex)
              : $"R{sourceRow + 1} C{colIndex + 1}");
          container.Bind(rowIndex, colIndex, content, cellTemplate, ColumnWidth, rowHeight, bindVersion);
        }
        container.UpdatePosition(colIndex * effectiveColumnWidth, rowOffset);
      }
    }

    var totalWidth = Math.Max(0, columnCount) * effectiveColumnWidth;
    var totalHeight = ResolveTotalRowHeight();
    if (cellHost.Width != totalWidth) cellHost.Width = totalWidth;
    if (cellHost.Height != totalHeight) cellHost.Height = totalHeight;
    if (scrollContent.Width != totalWidth) scrollContent.Width = totalWidth;
    if (scrollContent.Height != totalHeight) scrollContent.Height = totalHeight;
    RefreshContentRegions(rowCount, columnCount, rows);
    if (updateScrollViewer)
    {
      ApplyScrollOffset();
    }
    NotifyRowsRendered();
    SyncState();
  }

  public void ScrollToCell(int rowIndex, int columnIndex)
  {
    FocusedRowIndex = Math.Clamp(rowIndex, 0, Math.Max(0, EffectiveRowCount - 1));
    FocusedColumnIndex = Math.Clamp(columnIndex, 0, Math.Max(0, EffectiveColumnCount - 1));
    realizedRowStartIndex = Math.Clamp(FocusedRowIndex - Math.Max(0, Overscan), 0, Math.Max(0, EffectiveRowCount - Math.Max(1, realizedRowCount)));
    realizedColumnStartIndex = Math.Clamp(FocusedColumnIndex - Math.Max(0, Overscan), 0, Math.Max(0, EffectiveColumnCount - Math.Max(1, realizedColumnCount)));
    RefreshLayout();
    if (realizedCells.TryGetValue((FocusedRowIndex, FocusedColumnIndex), out var container))
    {
      container.Focus();
    }
  }

  public void ScrollTo(double scrollLeft, double scrollTop)
  {
    realizedColumnStartIndex = ResolveStart(scrollLeft, ColumnWidth, EffectiveColumnCount, realizedColumnCount);
    EnsureRowSizeIndex();
    realizedRowStartIndex = ResolveRowStart(scrollTop);
    RefreshLayout();
    NotifyScroll();
  }

  public void ScrollToLeft(double scrollLeft) =>
    ScrollTo(scrollLeft, ResolveRowOffset(realizedRowStartIndex));

  public void ScrollToRow(int rowIndex) => ScrollToCell(rowIndex, FocusedColumnIndex);

  public void ScrollToTop(double scrollTop) =>
    ScrollTo(realizedColumnStartIndex * Math.Max(1d, ColumnWidth), scrollTop);

  public void SetMeasuredRowHeight(int rowIndex, double height)
  {
    if (rowIndex < 0 || rowIndex >= EffectiveRowCount)
    {
      return;
    }

    EnsureRowSizeIndex();
    var nextHeight = Math.Max(1d, height);
    var previousHeight = ResolveRowHeight(rowIndex);
    if (!rowMeasurementCache.ContainsKey(rowIndex))
    {
      rowMeasurementOrder.Enqueue(rowIndex);
    }
    rowMeasurementCache[rowIndex] = nextHeight;
    rowSizeIndex.Update(rowIndex, previousHeight, nextHeight);
    TrimRowMeasurementCache();
    RefreshLayout();
  }

  public bool SetRowExpanded(string rowKey, bool expanded)
  {
    ArgumentException.ThrowIfNullOrWhiteSpace(rowKey);
    var currentlyExpanded = expandedRowKeys.ContainsKey(rowKey);
    if (currentlyExpanded == expanded)
    {
      return false;
    }
    if (expanded)
    {
      expandedRowKeys.Add(rowKey);
    }
    else
    {
      expandedRowKeys.Remove(rowKey);
    }
    var onRowExpand = OnRowExpand;
    if (onRowExpand is not null && TryGetRowByKey(rowKey, out var row) && row is not null)
    {
      onRowExpand(new FsusTableV2RowExpansion(row, expanded));
    }
    var onExpandedRowsChange = OnExpandedRowsChange;
    if (onExpandedRowsChange is not null)
    {
      onExpandedRowsChange(expandedRowKeys.ToSnapshotArray());
    }
    return true;
  }

  public void ResetExpandedRows()
  {
    expandedRowKeys.Clear();
    for (var i = 0; i < DefaultExpandedRowKeys.Count; i += 1)
    {
      var rowKey = DefaultExpandedRowKeys[i];
      if (!expandedRowKeys.ContainsKey(rowKey))
      {
        expandedRowKeys.Add(rowKey);
      }
    }
    var onExpandedRowsChange = OnExpandedRowsChange;
    if (onExpandedRowsChange is not null)
    {
      onExpandedRowsChange(expandedRowKeys.ToSnapshotArray());
    }
  }

  public bool SortColumn(string columnKey, FsusSortDirection direction)
  {
    ArgumentException.ThrowIfNullOrWhiteSpace(columnKey);
    var foundSortable = false;
    for (var i = 0; i < Columns.Count; i += 1)
    {
      var col = Columns[i];
      if (col.Key == columnKey && col.Sortable)
      {
        foundSortable = true;
        break;
      }
    }
    if (!foundSortable)
    {
      return false;
    }

    if (direction == FsusSortDirection.None)
    {
      lastSortColumnKey = null;
      lastSortDirection = FsusSortDirection.None;
      lastSortSummary = default;
    }
    else if (dataList.Count > 1)
    {
      var cultureName = CultureInfo.CurrentCulture.Name;
      if (lastSortDataMutationVersion == dataMutationVersion &&
        lastSortColumnKey == columnKey &&
        lastSortDirection != FsusSortDirection.None &&
        string.Equals(lastSortCultureName, cultureName, StringComparison.Ordinal))
      {
        if (lastSortDirection != direction)
        {
          FsusTableRowSorter.ReversePreservingTies(dataList, columnKey, ref lastSortSummary);
          lastSortDirection = direction;
          contentVersion++;
        }
      }
      else
      {
        lastSortSummary = FsusTableRowSorter.SortStable(dataList, columnKey, direction);
        lastSortDataMutationVersion = dataMutationVersion;
        lastSortColumnKey = columnKey;
        lastSortDirection = direction;
        lastSortCultureName = cultureName;
        contentVersion++;
      }
    }
    SortBy = new FsusTableV2Sort(columnKey, direction);
    SortState = SortBy;
    RefreshLayout();
    OnColumnSort?.Invoke(SortBy);
    return true;
  }

  public async ValueTask<bool> UpdateRowIndexAsync(
    Func<CancellationToken, ValueTask<IReadOnlyList<int>>> provider)
  {
    ArgumentNullException.ThrowIfNull(provider);
    if (backgroundCancellation is not null)
    {
      LastBackgroundCanceled = true;
      backgroundCancellation.Cancel();
    }

    using var cancellation = new CancellationTokenSource();
    backgroundCancellation = cancellation;
    var version = ++backgroundVersion;
    try
    {
      var result = await provider(cancellation.Token);
      if (cancellation.IsCancellationRequested || version != backgroundVersion)
      {
        return false;
      }

      var bounded = result.Take(Math.Max(1, LoadedRowIndexLimit)).ToArray();
      await CommitOnUiThreadAsync(() =>
      {
        if (version != backgroundVersion)
        {
          return;
        }
        loadedRowIndex.Clear();
        loadedRowIndex.AddRange(bounded);
        contentVersion++;
        RefreshLayout();
      });
      return true;
    }
    catch (OperationCanceledException)
    {
      return false;
    }
    finally
    {
      if (ReferenceEquals(backgroundCancellation, cancellation))
      {
        backgroundCancellation = null;
      }
    }
  }

  protected ValueTask<bool> HandleKeyAsync(Key key)
  {
    var row = FocusedRowIndex;
    var column = FocusedColumnIndex;
    switch (key)
    {
      case Key.Down:
        row++;
        break;
      case Key.Up:
        row--;
        break;
      case Key.Right:
        column++;
        break;
      case Key.Left:
        column--;
        break;
      default:
        return ValueTask.FromResult(false);
    }

    ScrollToCell(row, column);
    return ValueTask.FromResult(true);
  }

  protected override void OnKeyDown(KeyEventArgs e)
  {
    base.OnKeyDown(e);
    if (e.Handled)
    {
      return;
    }

    e.Handled = HandleKeyAsync(e.Key).GetAwaiter().GetResult();
  }

  public FsusTableV2BudgetResult EvaluateBudget() =>
    new(RealizedRowCount, RealizedColumnCount, RealizedCellCount, VirtualizationBudget);

  private void ClampStarts()
  {
    realizedRowStartIndex = Math.Clamp(realizedRowStartIndex, 0, Math.Max(0, EffectiveRowCount - Math.Max(1, realizedRowCount)));
    realizedColumnStartIndex = Math.Clamp(realizedColumnStartIndex, 0, Math.Max(0, EffectiveColumnCount - Math.Max(1, realizedColumnCount)));
  }

  private static int ResolveStart(double offset, double size, int count, int realizedCount) =>
    Math.Clamp(
      (int)Math.Floor(Math.Max(0d, offset) / Math.Max(1d, size)),
      0,
      Math.Max(0, count - Math.Max(1, realizedCount)));

  private void ResolveAxisIndices(
    List<int> output,
    int start,
    int count,
    int total,
    int frozen,
    int fixedPrefixCount,
    List<int>? fixedIndices)
  {
    output.Clear();
    var clampedFrozen = Math.Min(total, Math.Max(0, frozen));
    var clampedFixedPrefix = Math.Min(total, Math.Max(0, fixedPrefixCount));
    var windowEnd = Math.Min(total, start + count);

    if (clampedFrozen == 0 && clampedFixedPrefix == 0 && (fixedIndices is null || fixedIndices.Count == 0))
    {
      for (var index = start; index < windowEnd; index++)
      {
        output.Add(index);
      }
      return;
    }

    var prefixEnd = Math.Max(clampedFrozen, clampedFixedPrefix);
    if ((fixedIndices is null || fixedIndices.Count == 0) && prefixEnd <= windowEnd)
    {
      if (start <= prefixEnd)
      {
        for (var index = 0; index < windowEnd; index++)
        {
          output.Add(index);
        }
      }
      else
      {
        for (var index = 0; index < prefixEnd; index++)
        {
          output.Add(index);
        }
        for (var index = start; index < windowEnd; index++)
        {
          output.Add(index);
        }
      }
      return;
    }

    axisIndicesSetScratch.Clear();
    for (var index = 0; index < prefixEnd; index++)
    {
      axisIndicesSetScratch.Add(index);
    }
    for (var index = start; index < windowEnd; index++)
    {
      axisIndicesSetScratch.Add(index);
    }
    if (fixedIndices is not null)
    {
      for (var i = 0; i < fixedIndices.Count; i++)
      {
        var index = fixedIndices[i];
        if (index >= 0 && index < total)
        {
          axisIndicesSetScratch.Add(index);
        }
      }
    }
    foreach (var index in axisIndicesSetScratch)
    {
      output.Add(index);
    }
    output.Sort();
  }

  private int ResolveSourceRow(int row) =>
    row >= 0 && row < loadedRowIndex.Count ? loadedRowIndex[row] : row;

  private FsusDataTableRow? ResolveDataRow(int row)
  {
    if (row >= 0 && row < fixedDataList.Count)
    {
      return fixedDataList[row];
    }
    var dataIndex = row - fixedDataList.Count;
    return dataIndex >= 0 && dataIndex < dataList.Count ? dataList[dataIndex] : null;
  }

  private object? ResolveCellContent(
    FsusDataTableRow row,
    FsusDataTableColumn column,
    int rowIndex,
    int columnIndex)
  {
    var context = new FsusDataTableCellContext(
      row,
      column,
      row.GetValue(column.Key),
      rowIndex,
      columnIndex);
    return DataGetter?.Invoke(context) ??
      column.CellRenderer?.Invoke(context) ??
      context.Value;
  }

  private void RefreshContentRegions(
    int rowCount,
    int columnCount,
    List<int> realizedRows)
  {
    var effectiveColumnWidth = Math.Max(1d, ColumnWidth);
    var totalWidth = Math.Max(0, columnCount) * effectiveColumnWidth;
    var headerContent = HeaderContent;
    var headerCellContent = HeaderCellContent;
    var headerHeightSetting = HeaderHeight;

    var headersDirty =
      !ReferenceEquals(lastHeaderContentTemplate, headerContent) ||
      !ReferenceEquals(lastHeaderCellContentTemplate, headerCellContent) ||
      lastHeaderHeight != headerHeightSetting ||
      lastHeaderHeightsVersion != headerHeightsVersion ||
      lastHeaderColumnsVersion != columnsVersion ||
      lastHeaderColumnCount != columnCount ||
      lastHeaderColumnWidth != effectiveColumnWidth;

    if (headersDirty)
    {
      lastHeaderContentTemplate = headerContent;
      lastHeaderCellContentTemplate = headerCellContent;
      lastHeaderHeight = headerHeightSetting;
      lastHeaderHeightsVersion = headerHeightsVersion;
      lastHeaderColumnsVersion = columnsVersion;
      lastHeaderColumnCount = columnCount;
      lastHeaderColumnWidth = effectiveColumnWidth;

      double totalHeaderHeight;
      double[]? resolvedHeaderHeights = null;
      if (headerHeights.Count > 0)
      {
        resolvedHeaderHeights = new double[headerHeights.Count];
        totalHeaderHeight = 0d;
        for (var i = 0; i < headerHeights.Count; i += 1)
        {
          var h = Math.Max(0d, headerHeights[i]);
          resolvedHeaderHeights[i] = h;
          totalHeaderHeight += h;
        }
      }
      else
      {
        totalHeaderHeight = Math.Max(0d, headerHeightSetting);
      }

      if (headerHost.Height != totalHeaderHeight) headerHost.Height = totalHeaderHeight;
      if (headerHost.Width != totalWidth) headerHost.Width = totalWidth;
      var showHeaderHost = headerContent is not null && totalHeaderHeight > 0;
      if (headerHost.IsVisible != showHeaderHost) headerHost.IsVisible = showHeaderHost;

      if (headerHost.Children.Count > 0) headerHost.Children.Clear();
      if (headerContent is not null)
      {
        var headerCells = new object?[Columns.Count];
        for (var i = 0; i < Columns.Count; i += 1)
        {
          headerCells[i] = Columns[i].RenderHeader();
        }
        var headerCount = resolvedHeaderHeights?.Length ?? 1;
        var top = 0d;
        for (var headerIndex = 0; headerIndex < headerCount; headerIndex++)
        {
          var rowHeight = resolvedHeaderHeights is not null ? resolvedHeaderHeights[headerIndex] : totalHeaderHeight;
          var presenter = new ContentControl
          {
            Content = new FsusTableV2HeaderContext(headerCells, Columns, headerIndex),
            ContentTemplate = headerContent,
            Width = totalWidth,
            Height = rowHeight,
          };
          Canvas.SetTop(presenter, top);
          headerHost.Children.Add(presenter);
          top += rowHeight;
        }
      }

      if (headerCellHost.Height != totalHeaderHeight) headerCellHost.Height = totalHeaderHeight;
      if (headerCellHost.Width != totalWidth) headerCellHost.Width = totalWidth;
      if (headerCellHost.Children.Count > 0) headerCellHost.Children.Clear();
      if (headerContent is null && headerCellContent is not null && totalHeaderHeight > 0)
      {
        var headerCount = resolvedHeaderHeights?.Length ?? 1;
        var top = 0d;
        for (var headerIndex = 0; headerIndex < headerCount; headerIndex++)
        {
          var rowHeight = resolvedHeaderHeights is not null ? resolvedHeaderHeights[headerIndex] : totalHeaderHeight;
          for (var columnIndex = 0; columnIndex < Columns.Count; columnIndex++)
          {
            var presenter = new ContentControl
            {
              Content = new FsusTableV2HeaderCellContext(
                Columns,
                Columns[columnIndex],
                columnIndex,
                headerIndex,
                new Dictionary<string, object?>
                {
                  ["left"] = columnIndex * effectiveColumnWidth,
                  ["top"] = top,
                  ["width"] = effectiveColumnWidth,
                  ["height"] = rowHeight,
                }),
              ContentTemplate = headerCellContent,
              Width = effectiveColumnWidth,
              Height = rowHeight,
            };
            Canvas.SetLeft(presenter, columnIndex * effectiveColumnWidth);
            Canvas.SetTop(presenter, top);
            headerCellHost.Children.Add(presenter);
          }
          top += rowHeight;
        }
      }
    }

    if (rowContentHost.Width != cellHost.Width) rowContentHost.Width = cellHost.Width;
    if (rowContentHost.Height != cellHost.Height) rowContentHost.Height = cellHost.Height;
    var rowContent = RowContent;
    if (rowContent is null)
    {
      if (realizedRowPresenters.Count > 0)
      {
        foreach (var presenter in realizedRowPresenters.Values)
        {
          presenter.Content = null;
          presenter.ContentTemplate = null;
          rowPresenterPool.Push(presenter);
        }
        realizedRowPresenters.Clear();
        realizedRowPresenterMeta.Clear();
      }
      if (rowContentHost.Children.Count > 0)
      {
        rowContentHost.Children.Clear();
      }
      lastRowContentTemplate = null;
    }
    else
    {
      var templateChanged = !ReferenceEquals(lastRowContentTemplate, rowContent);
      lastRowContentTemplate = rowContent;

      desiredRowPresentersScratch.Clear();
      for (var i = 0; i < realizedRows.Count; i += 1)
      {
        desiredRowPresentersScratch.Add(realizedRows[i]);
      }

      staleRowPresentersScratch.Clear();
      foreach (var key in realizedRowPresenters.Keys)
      {
        if (!desiredRowPresentersScratch.Contains(key))
        {
          staleRowPresentersScratch.Add(key);
        }
      }
      for (var i = 0; i < staleRowPresentersScratch.Count; i += 1)
      {
        var staleKey = staleRowPresentersScratch[i];
        var presenter = realizedRowPresenters[staleKey];
        realizedRowPresenters.Remove(staleKey);
        realizedRowPresenterMeta.Remove(staleKey);
        rowContentHost.Children.Remove(presenter);
        presenter.Content = null;
        presenter.ContentTemplate = null;
        rowPresenterPool.Push(presenter);
      }

      var colCount = Columns.Count;
      var hostWidth = cellHost.Width;
      for (var ri = 0; ri < realizedRows.Count; ri += 1)
      {
        var rowIndex = realizedRows[ri];
        var row = ResolveDataRow(ResolveSourceRow(rowIndex));
        if (row is null)
        {
          if (realizedRowPresenters.Remove(rowIndex, out var orphan))
          {
            realizedRowPresenterMeta.Remove(rowIndex);
            rowContentHost.Children.Remove(orphan);
            orphan.Content = null;
            orphan.ContentTemplate = null;
            rowPresenterPool.Push(orphan);
          }
          continue;
        }

        var rowTop = ResolveRowOffset(rowIndex);
        var rowHeight = ResolveRowHeight(rowIndex);
        if (!templateChanged &&
          realizedRowPresenters.TryGetValue(rowIndex, out var existingPresenter) &&
          realizedRowPresenterMeta.TryGetValue(rowIndex, out var meta) &&
          meta.Version == contentVersion &&
          meta.Top == rowTop &&
          meta.Height == rowHeight &&
          meta.Width == hostWidth)
        {
          continue;
        }

        if (!realizedRowPresenters.TryGetValue(rowIndex, out var presenter))
        {
          presenter = rowPresenterPool.Count > 0 ? rowPresenterPool.Pop() : new ContentControl();
          realizedRowPresenters[rowIndex] = presenter;
          rowContentHost.Children.Add(presenter);
        }

        var rowCells = new object?[colCount];
        for (var colIndex = 0; colIndex < colCount; colIndex += 1)
        {
          rowCells[colIndex] = ResolveCellContent(row, Columns[colIndex], rowIndex, colIndex);
        }
        if (!ReferenceEquals(presenter.ContentTemplate, rowContent)) presenter.ContentTemplate = rowContent;
        if (presenter.Width != hostWidth) presenter.Width = hostWidth;
        if (presenter.Height != rowHeight) presenter.Height = rowHeight;
        presenter.Content = new FsusTableV2RowContext(
          rowCells,
          new Dictionary<string, object?>
          {
            ["top"] = rowTop,
            ["height"] = rowHeight,
            ["width"] = hostWidth,
          },
          Columns,
          0,
          row,
          rowIndex,
          false);
        Canvas.SetTop(presenter, rowTop);
        realizedRowPresenterMeta[rowIndex] = (contentVersion, rowTop, rowHeight, hostWidth);
      }
    }

    if (!ReferenceEquals(emptyHost.Content, Data)) emptyHost.Content = Data;
    if (!ReferenceEquals(emptyHost.ContentTemplate, EmptyContent)) emptyHost.ContentTemplate = EmptyContent;
    var emptyVisible = rowCount == 0 && EmptyContent is not null;
    if (emptyHost.IsVisible != emptyVisible) emptyHost.IsVisible = emptyVisible;

    if (!ReferenceEquals(overlayHost.Content, Data)) overlayHost.Content = Data;
    if (!ReferenceEquals(overlayHost.ContentTemplate, OverlayContent)) overlayHost.ContentTemplate = OverlayContent;
    var overlayVisible = OverlayContent is not null;
    if (overlayHost.IsVisible != overlayVisible) overlayHost.IsVisible = overlayVisible;

    var footerHeightValue = Math.Max(0d, FooterHeight);
    if (footerHost.Height != footerHeightValue) footerHost.Height = footerHeightValue;
    if (!ReferenceEquals(footerHost.Content, Data)) footerHost.Content = Data;
    if (!ReferenceEquals(footerHost.ContentTemplate, FooterContent)) footerHost.ContentTemplate = FooterContent;
    var footerVisible = FooterContent is not null && FooterHeight > 0;
    if (footerHost.IsVisible != footerVisible) footerHost.IsVisible = footerVisible;
  }

  private FsusTableV2CellContainer AcquireCell()
  {
    if (cellPool.TryDequeue(out var cell))
    {
      RecycledCellCount++;
      return cell;
    }

    CreatedCellCount++;
    return new FsusTableV2CellContainer(++nextContainerId);
  }

  private void RecycleCell(FsusTableV2CellContainer cell)
  {
    cell.Recycle();
    if (cellPool.Count < Math.Max(0, ContainerPoolLimit))
    {
      cellPool.Enqueue(cell);
    }
    else
    {
      DiscardedCellCount++;
    }
  }

  private void ApplyScrollOffset()
  {
    isApplyingScroll = true;
    try
    {
      scrollViewer.Offset = new Vector(
        realizedColumnStartIndex * Math.Max(1d, ColumnWidth),
        ResolveRowOffset(realizedRowStartIndex));
    }
    finally
    {
      isApplyingScroll = false;
    }
  }

  private void EnsureRowSizeIndex()
  {
    if (EstimatedRowHeight is null)
    {
      return;
    }
    rowSizeIndex.Ensure(EffectiveRowCount, EstimatedRowHeight.Value, rowMeasurementCache);
  }

  private double ResolveRowHeight(int rowIndex) =>
    EstimatedRowHeight is not null && rowMeasurementCache.TryGetValue(rowIndex, out var measured)
      ? measured
      : Math.Max(1d, EstimatedRowHeight ?? RowHeight);

  private double ResolveRowOffset(int rowIndex) =>
    EstimatedRowHeight is null
      ? Math.Clamp(rowIndex, 0, EffectiveRowCount) * Math.Max(1d, RowHeight)
      : rowSizeIndex.PrefixSize(rowIndex);

  private double ResolveTotalRowHeight() =>
    EstimatedRowHeight is null
      ? Math.Max(0, EffectiveRowCount) * Math.Max(1d, RowHeight)
      : rowSizeIndex.TotalSize;

  private int ResolveRowStart(double offset) =>
    EstimatedRowHeight is null
      ? ResolveStart(offset, RowHeight, EffectiveRowCount, realizedRowCount)
      : Math.Clamp(
          rowSizeIndex.FindIndex(offset),
          0,
          Math.Max(0, EffectiveRowCount - Math.Max(1, realizedRowCount)));

  private int ResolveVisibleRowCount(int rowCount)
  {
    if (rowCount <= 0)
    {
      return 0;
    }

    var visible = 0;
    var covered = 0d;
    for (var row = realizedRowStartIndex; row < rowCount && covered < viewport.Height; row++)
    {
      covered += ResolveRowHeight(row);
      visible++;
    }
    return Math.Max(1, visible + Math.Max(0, Overscan));
  }

  private void TrimRowMeasurementCache()
  {
    while (rowMeasurementCache.Count > Math.Max(0, RetainedRowMeasurementLimit) &&
      rowMeasurementOrder.TryDequeue(out var rowIndex))
    {
      if (!rowMeasurementCache.Remove(rowIndex, out var previousHeight))
      {
        continue;
      }
      rowSizeIndex.Update(rowIndex, previousHeight, Math.Max(1d, EstimatedRowHeight ?? RowHeight));
    }
  }

  private void NotifyRowsRendered()
  {
    if (EffectiveRowCount == 0 || realizedRowCount == 0)
    {
      return;
    }
    var stopIndex = Math.Min(EffectiveRowCount - 1, realizedRowStartIndex + realizedRowCount - 1);
    OnRowsRendered?.Invoke(new FsusTableV2RowsRendered(
      realizedRowStartIndex,
      stopIndex,
      realizedRowStartIndex,
      stopIndex));
  }

  private void NotifyScroll()
  {
    var position = new FsusTableV2ScrollPosition(
      realizedColumnStartIndex * Math.Max(1d, ColumnWidth),
      ResolveRowOffset(realizedRowStartIndex));
    OnScroll?.Invoke(position);
    var distance = Math.Max(0d, ResolveTotalRowHeight() - position.ScrollTop - viewport.Height);
    if (distance <= 0d)
    {
      OnEndReached?.Invoke(distance);
    }
  }

  private static async Task CommitOnUiThreadAsync(Action action)
  {
    if (Dispatcher.UIThread.CheckAccess())
    {
      action();
      return;
    }

    await Dispatcher.UIThread.InvokeAsync(action);
  }

  private void SyncState()
  {
    FsusComponentClasses.Ensure(this, "fsus-virtualized", IsVirtualized);
    var effectiveRows = EffectiveRowCount;
    var effectiveCols = EffectiveColumnCount;
    var realizedCount = RealizedCellCount;
    if (lastAutomationNameRowCount != effectiveRows ||
      !string.Equals(lastAutomationAccessibleName, AccessibleName, StringComparison.Ordinal))
    {
      lastAutomationNameRowCount = effectiveRows;
      lastAutomationAccessibleName = AccessibleName;
      var automationName = FsusComponentClasses.ResolveName(AccessibleName, effectiveRows);
      if (!string.Equals(lastAutomationName, automationName, StringComparison.Ordinal))
      {
        AutomationProperties.SetName(this, automationName);
        lastAutomationName = automationName;
        AutomationUpdateCount++;
      }
    }
    if (AutomationProperties.GetControlTypeOverride(this) != AutomationControlType.DataGrid)
    {
      AutomationProperties.SetControlTypeOverride(this, AutomationControlType.DataGrid);
      AutomationUpdateCount++;
    }
    if (lastStatusRowCount != effectiveRows ||
      lastStatusColumnCount != effectiveCols ||
      lastStatusRealizedCellCount != realizedCount)
    {
      lastStatusRowCount = effectiveRows;
      lastStatusColumnCount = effectiveCols;
      lastStatusRealizedCellCount = realizedCount;
      var automationStatus = $"{effectiveRows.ToString(CultureInfo.InvariantCulture)} rows, {effectiveCols.ToString(CultureInfo.InvariantCulture)} columns, {realizedCount.ToString(CultureInfo.InvariantCulture)} realized cells";
      if (!string.Equals(lastAutomationStatus, automationStatus, StringComparison.Ordinal))
      {
        AutomationProperties.SetItemStatus(this, automationStatus);
        lastAutomationStatus = automationStatus;
        AutomationUpdateCount++;
      }
    }
  }

  private void OnRowsMutated()
  {
    rowKeyIndexDirty = true;
    dataMutationVersion++;
    contentVersion++;
  }

  private void OnColumnsMutated()
  {
    columnsVersion++;
    contentVersion++;
  }

  private bool TryGetRowByKey(string rowKey, out FsusDataTableRow? row)
  {
    if (rowKeyIndexDirty)
    {
      rowKeyIndex.Clear();
      rowKeyIndex.EnsureCapacity(fixedDataList.Count + dataList.Count);
      for (var i = 0; i < fixedDataList.Count; i += 1)
      {
        var candidate = fixedDataList[i];
        rowKeyIndex.TryAdd(candidate.Key, candidate);
      }
      for (var i = 0; i < dataList.Count; i += 1)
      {
        var candidate = dataList[i];
        rowKeyIndex.TryAdd(candidate.Key, candidate);
      }
      rowKeyIndexDirty = false;
    }
    return rowKeyIndex.TryGetValue(rowKey, out row);
  }

  private sealed class TrackedRowCollection(List<FsusDataTableRow> backing, Action onMutated)
    : Collection<FsusDataTableRow>(backing)
  {
    protected override void InsertItem(int index, FsusDataTableRow item)
    {
      base.InsertItem(index, item);
      onMutated();
    }

    protected override void SetItem(int index, FsusDataTableRow item)
    {
      base.SetItem(index, item);
      onMutated();
    }

    protected override void RemoveItem(int index)
    {
      base.RemoveItem(index);
      onMutated();
    }

    protected override void ClearItems()
    {
      base.ClearItems();
      onMutated();
    }
  }

  private sealed class TrackedCollection<T>(Action onMutated) : Collection<T>
  {
    protected override void InsertItem(int index, T item)
    {
      base.InsertItem(index, item);
      onMutated();
    }

    protected override void SetItem(int index, T item)
    {
      base.SetItem(index, item);
      onMutated();
    }

    protected override void RemoveItem(int index)
    {
      base.RemoveItem(index);
      onMutated();
    }

    protected override void ClearItems()
    {
      base.ClearItems();
      onMutated();
    }
  }

  private sealed class IndexedKeyCollection : Collection<string>
  {
    private readonly List<string> list;
    private readonly Dictionary<string, int> keyCounts = new(StringComparer.Ordinal);

    public IndexedKeyCollection()
      : this([])
    {
    }

    private IndexedKeyCollection(List<string> backing)
      : base(backing)
    {
      list = backing;
    }

    internal bool ContainsKey(string key) => keyCounts.ContainsKey(key);

    internal string[] ToSnapshotArray() => list.Count == 0 ? [] : list.ToArray();

    protected override void InsertItem(int index, string item)
    {
      base.InsertItem(index, item);
      keyCounts[item] = keyCounts.TryGetValue(item, out var count) ? count + 1 : 1;
    }

    protected override void SetItem(int index, string item)
    {
      var previous = this[index];
      DecrementKey(previous);
      base.SetItem(index, item);
      keyCounts[item] = keyCounts.TryGetValue(item, out var count) ? count + 1 : 1;
    }

    protected override void RemoveItem(int index)
    {
      var previous = this[index];
      base.RemoveItem(index);
      DecrementKey(previous);
    }

    protected override void ClearItems()
    {
      base.ClearItems();
      keyCounts.Clear();
    }

    private void DecrementKey(string key)
    {
      if (keyCounts.TryGetValue(key, out var count))
      {
        if (count <= 1) keyCounts.Remove(key);
        else keyCounts[key] = count - 1;
      }
    }
  }
}
