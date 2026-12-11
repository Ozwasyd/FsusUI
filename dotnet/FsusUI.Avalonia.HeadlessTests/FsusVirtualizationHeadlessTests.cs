using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Controls.Templates;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using Avalonia.Threading;
using FsusUI.Avalonia.Controls;
using System.Runtime.CompilerServices;

namespace FsusUI.Avalonia.HeadlessTests;

public class FsusVirtualizationHeadlessTests
{
  [Fact]
  public void VariableSizeIndexGrowsWithEstimatesAndAppliesTheFirstDeviation()
  {
    const double estimate = 32.1;
    const int row = 50_000;
    const int itemCount = 1_000_000;
    var index = new FsusVariableSizeIndex();
    var measurements = new Dictionary<int, double> { [row] = estimate };
    index.Ensure(100, estimate, measurements);

    var startBytes = GC.GetAllocatedBytesForCurrentThread();
    index.Ensure(itemCount, estimate, measurements);
    index.Update(row, estimate, estimate);
    var allocatedBytes = GC.GetAllocatedBytesForCurrentThread() - startBytes;

    Assert.InRange(allocatedBytes, 0, 32 * 1024);
    Assert.Equal(itemCount * estimate, index.TotalSize);
    Assert.Equal(2, index.FindIndex(Math.BitDecrement(3 * estimate)));
    Assert.Equal(1021, index.FindIndex(1021 * estimate));
    Assert.Equal(0, index.FindIndex(double.NaN));
    Assert.Equal(itemCount - 1, index.FindIndex(double.PositiveInfinity));
    var rowTop = index.PrefixSize(row);
    Assert.Equal(row - 1, index.FindIndex(Math.BitDecrement(rowTop)));
    Assert.Equal(row, index.FindIndex(rowTop));

    index.Update(row, estimate, estimate + 8);
    Assert.Equal((row + 1) * estimate + 8, index.PrefixSize(row + 1));
    Assert.Equal(row, index.FindIndex(rowTop + estimate + 4));
    Assert.Equal(itemCount * estimate + 8, index.TotalSize);

    index.Ensure(row, estimate, measurements);
    Assert.Equal(rowTop, index.TotalSize);
    Assert.Equal(row - 1, index.FindIndex(rowTop));
  }

  [AvaloniaFact]
  public void VirtualListRealizesFixedAndVariableWindowsWithMeasurementCacheAndRecycling()
  {
    var list = new FsusVirtualList
    {
      AccessibleName = "Activity stream",
      ItemCount = 100_000,
      FixedItemSize = 32,
      ViewportSize = 320,
      Overscan = 2,
      ItemKeyProvider = index => $"item-{index}",
    };

    list.RefreshWindow();

    Assert.True(list.IsVirtualized);
    Assert.Equal(12, list.RealizedItems.Count);
    Assert.Equal(0, list.RealizedItems[0].Index);
    Assert.Equal("item-0", list.RealizedItems[0].Key);
    Assert.True(list.RealizedContainerCount <= list.VirtualizationBudget.RealizedContainers);
    Assert.Equal(list.RealizedContainerCount, list.RealizedVisualCount);
    Assert.Equal(12, list.VisualHost.Children.Count);
    Assert.All(list.RealizedContainers, container =>
    {
      Assert.True(container.ContainerId > 0);
      Assert.True(container.Index >= 0);
      Assert.NotNull(container.Content);
      var peer = ControlAutomationPeer.CreatePeerForElement(container);
      Assert.NotNull(peer);
      Assert.Equal(AutomationControlType.ListItem, peer.GetAutomationControlType());
    });
    var initialContainerIds = list.RealizedContainers.Select(container => container.ContainerId).Order().ToArray();

    list.ScrollToIndex(500);

    Assert.Equal(498, list.RealizedItems[0].Index);
    Assert.Equal("item-498", list.RealizedItems[0].Key);
    Assert.True(list.RecycledContainerCount > 0);
    Assert.Equal(initialContainerIds, list.RealizedContainers.Select(container => container.ContainerId).Order().ToArray());

    list.SizeMode = FsusVirtualSizeMode.Variable;
    list.SetMeasuredSize(498, 48);
    list.SetMeasuredSize(499, 40);
    list.ScrollToIndex(499);

    Assert.Equal(2, list.RetainedMeasurementCount);
    Assert.Equal(40, list.GetResolvedSize(499));
    Assert.Contains(list.RealizedItems, item => item.Index == 499);
  }

  [AvaloniaFact]
  public void VariableListUsesLogarithmicIndexMaintainsAnchorAndBoundsCachesAndPool()
  {
    var list = new FsusVirtualList
    {
      ItemCount = 100_000,
      FixedItemSize = 32,
      ViewportSize = 320,
      Overscan = 2,
      SizeMode = FsusVirtualSizeMode.Variable,
      ContainerPoolLimit = 2,
      VirtualizationBudget = new FsusVirtualListBudget(64, 4, 8, 512),
    };
    list.RefreshWindow();
    list.ScrollToIndex(50_000);
    var offsetBeforeMeasurement = list.ScrollOffset;

    list.SetMeasuredSize(10, 64);

    Assert.Equal(offsetBeforeMeasurement + 32, list.ScrollOffset);
    Assert.InRange(list.LastIndexLookupSteps, 1, 18);
    Assert.InRange(list.LastOffsetLookupSteps, 1, 18);
    for (var index = 0; index < 12; index++)
    {
      list.SetMeasuredSize(index, 40 + index);
    }
    Assert.Equal(4, list.RetainedMeasurementCount);

    list.ItemCount = 1;
    list.ScrollToIndex(0);
    Assert.InRange(list.ContainerPoolCount, 0, 2);
    Assert.True(list.DiscardedContainerCount > 0);
  }

  [AvaloniaFact]
  public async Task VirtualListBoundsLoadedWindowAndDoesNotRepeatAutomationWrites()
  {
    var list = new FsusVirtualList
    {
      AccessibleName = "Bounded async stream",
      ItemCount = 10_000,
      LoadedWindowLimit = 8,
      SourceProvider = (window, _) => ValueTask.FromResult<IReadOnlyList<FsusVirtualListItem>>(
        Enumerable.Range(window.StartIndex, 64)
          .Select(index => new FsusVirtualListItem(index, $"item-{index}", $"Item {index}"))
          .ToArray()),
    };
    list.RefreshWindow();
    var automationUpdates = list.AutomationUpdateCount;
    list.RefreshWindow();

    Assert.Equal(automationUpdates, list.AutomationUpdateCount);
    Assert.True(await list.LoadWindowAsync());
    Assert.Equal(8, list.LoadedItems.Count);
    Assert.Equal(list.RealizedContainerCount, list.VisualHost.Children.Count);
  }

  [AvaloniaFact]
  public async Task VirtualListKeepsAnchorSupportsKeyboardStatesAndAsyncCancellation()
  {
    var list = new KeyboardVirtualList
    {
      AccessibleName = "Async stream",
      ItemCount = 1000,
      FixedItemSize = 24,
      ViewportSize = 120,
      Overscan = 1,
      ItemKeyProvider = index => $"row-{index}",
    };
    list.RefreshWindow();
    list.ScrollToIndex(50);

    var anchor = list.CaptureAnchor();
    list.AdjustForItemsInsertedBeforeAnchor(anchor, insertedCount: 3, insertedSize: 24);

    Assert.Equal("row-50", list.AnchorKey);
    Assert.Equal((50 + 3) * 24, list.ScrollOffset);

    Assert.True(await list.PressAsync(Key.Down));
    Assert.Equal(51, list.FocusedIndex);
    Assert.Equal("ready, 1000 items, focus 52 of 1000", AutomationProperties.GetItemStatus(list));

    list.State = FsusVirtualListState.Loading;
    list.RefreshWindow();
    Assert.Equal("Loading items", list.DisplayText);
    Assert.Contains("fsus-loading", list.Classes);

    list.State = FsusVirtualListState.Error;
    list.ErrorMessage = "Source failed";
    list.RefreshWindow();
    Assert.Equal("Source failed", list.DisplayText);
    Assert.Contains("fsus-error", list.Classes);

    list.ItemCount = 0;
    list.State = FsusVirtualListState.Ready;
    list.RefreshWindow();
    Assert.Equal("No items", list.DisplayText);
    Assert.Contains("fsus-empty", list.Classes);

    var firstCompletion = new TaskCompletionSource<IReadOnlyList<FsusVirtualListItem>>();
    var firstCanceled = false;
    var calls = 0;
    list.SourceProvider = (window, cancellationToken) =>
    {
      calls++;
      if (calls == 1)
      {
        cancellationToken.Register(() =>
        {
          firstCanceled = true;
          firstCompletion.TrySetCanceled(cancellationToken);
        });
        return new ValueTask<IReadOnlyList<FsusVirtualListItem>>(firstCompletion.Task);
      }

      return ValueTask.FromResult<IReadOnlyList<FsusVirtualListItem>>([
        new FsusVirtualListItem(window.StartIndex, $"row-{window.StartIndex}", $"Row {window.StartIndex}"),
      ]);
    };

    var first = list.LoadWindowAsync();
    var second = await list.LoadWindowAsync();
    var firstResult = await first;

    Assert.False(firstResult);
    Assert.True(second);
    Assert.True(firstCanceled);
    Assert.True(list.LastLoadCanceled);
    Assert.Equal("row-0", list.LoadedItems[0].Key);
  }

  [AvaloniaFact]
  public void AutoResizerObservesArrangedViewportAndHonorsDisabledAxes()
  {
    var observations = new List<Size>();
    var resizer = new FsusAutoResizer
    {
      OnResize = observations.Add,
    };

    resizer.Measure(new Size(320, 180));
    resizer.Arrange(new Rect(0, 0, 320, 180));

    Assert.Equal(new Size(320, 180), resizer.Viewport);
    Assert.Equal(new Size(320, 180), Assert.Single(observations));

    resizer.DisableWidth = true;
    Assert.True(resizer.Resize(new Size(640, 240)));
    Assert.Equal(new Size(320, 240), resizer.Viewport);
    Assert.Equal(new Size(320, 240), observations[^1]);

    resizer.DisableHeight = true;
    Assert.False(resizer.Resize(new Size(800, 500)));
    Assert.Equal(2, observations.Count);
  }

  [AvaloniaFact]
  public void AutoResizerAndTableV2VirtualizeRowsColumnsResizeAndBudget()
  {
    var resizer = new FsusAutoResizer
    {
      AccessibleName = "Table viewport",
    };

    Assert.True(resizer.Resize(new Size(960, 480)));
    Assert.Equal(new Size(960, 480), resizer.Viewport);

    var table = new FsusTableV2
    {
      AccessibleName = "Large table",
      RowCount = 100_000,
      ColumnCount = 80,
      RowHeight = 32,
      ColumnWidth = 120,
      Overscan = 2,
    };
    table.AttachResizer(resizer);
    table.RefreshLayout();

    Assert.True(table.IsVirtualized);
    Assert.True(table.RealizedRowCount <= table.VirtualizationBudget.RealizedRows);
    Assert.True(table.RealizedColumnCount <= table.VirtualizationBudget.RealizedColumns);
    Assert.True(table.RealizedCellCount <= table.VirtualizationBudget.RealizedCells);
    Assert.Equal(table.RealizedCellCount, table.RealizedVisualCount);
    Assert.True(table.RealizedCellCount < table.RowCount * table.ColumnCount);
    Assert.All(table.RealizedCells, cell =>
    {
      Assert.True(cell.RowIndex >= 0);
      Assert.True(cell.ColumnIndex >= 0);
      Assert.NotNull(cell.Content);
      var peer = ControlAutomationPeer.CreatePeerForElement(cell);
      Assert.NotNull(peer);
      Assert.Equal(AutomationControlType.DataItem, peer.GetAutomationControlType());
    });
    var initialCellIds = table.RealizedCells.Select(cell => cell.ContainerId).Order().ToArray();

    table.ScrollToCell(99_950, 70);

    Assert.Equal(99_948, table.RealizedRowStartIndex);
    Assert.Equal(68, table.RealizedColumnStartIndex);
    Assert.Equal("row 99951 of 100000, column 71 of 80", table.FocusedCellStatus);
    Assert.True(table.RecycledCellCount > 0);
    Assert.Equal(initialCellIds, table.RealizedCells.Select(cell => cell.ContainerId).Order().ToArray());
    Assert.Equal(AutomationControlType.DataGrid, AutomationProperties.GetControlTypeOverride(table));
  }

  [AvaloniaFact]
  public void TableV2BindsTypedRowsFixedColumnsAndRealKeyboardScroll()
  {
    var table = new FsusTableV2
    {
      AccessibleName = "Typed table",
      RowHeight = 32,
      ColumnWidth = 120,
      Overscan = 0,
    };
    table.Columns.Add(new FsusDataTableColumn("name", "Name")
    {
      Fixed = FsusDataTableFixedColumn.Left,
    });
    table.Columns.Add(new FsusDataTableColumn("score", "Score"));
    table.Columns.Add(new FsusDataTableColumn("owner", "Owner")
    {
      Fixed = FsusDataTableFixedColumn.Right,
    });
    for (var row = 0; row < 100; row++)
    {
      table.Data.Add(FsusDataTableRow.From($"row-{row}", new Dictionary<string, object?>
      {
        ["name"] = $"Row {row}",
        ["score"] = row,
        ["owner"] = "FsusUI",
      }));
    }
    table.AttachResizer(new FsusAutoResizer { Viewport = new Size(240, 96) });
    table.RefreshLayout();

    Assert.Equal(100, table.EffectiveRowCount);
    Assert.Equal(3, table.EffectiveColumnCount);
    Assert.Contains(table.RealizedCells, cell => cell.ColumnIndex == 0);
    Assert.Contains(table.RealizedCells, cell => cell.ColumnIndex == 2);

    table.ScrollToRow(50);
    Assert.Equal(50, table.FocusedRowIndex);
    Assert.Contains(table.RealizedCells, cell => cell.RowIndex == 50 && Equals(cell.Content, "Row 50"));

    var key = new KeyEventArgs
    {
      RoutedEvent = InputElement.KeyDownEvent,
      Key = Key.Right,
    };
    table.RaiseEvent(key);

    Assert.True(key.Handled);
    Assert.Equal(1, table.FocusedColumnIndex);
    table.ScrollToLeft(120);
    Assert.Equal(1, table.RealizedColumnStartIndex);
  }

  [AvaloniaFact]
  public void TableV2MeasuresDynamicRowsAndRaisesRealScrollCallbacks()
  {
    FsusTableV2RowsRendered? rendered = null;
    FsusTableV2ScrollPosition? scrolled = null;
    var endReached = 0;
    var table = new FsusTableV2
    {
      RowCount = 100,
      ColumnCount = 2,
      EstimatedRowHeight = 24,
      ColumnWidth = 120,
      Overscan = 0,
      OnRowsRendered = value => rendered = value,
      OnScroll = value => scrolled = value,
      OnEndReached = _ => endReached++,
    };
    table.AttachResizer(new FsusAutoResizer { Viewport = new Size(240, 72) });
    table.RefreshLayout();

    Assert.Equal(3, table.RealizedRowCount);
    Assert.Equal(0, rendered?.StartIndex);
    Assert.Equal(2, rendered?.StopIndex);

    table.SetMeasuredRowHeight(0, 60);
    var secondRow = Assert.Single(
      table.RealizedCells,
      cell => cell.RowIndex == 1 && cell.ColumnIndex == 0);
    Assert.Equal(60, Canvas.GetTop(secondRow));
    Assert.Equal(1, table.RetainedRowMeasurementCount);

    table.ScrollToTop(60);
    Assert.Equal(1, table.RealizedRowStartIndex);
    Assert.Equal(60, scrolled?.ScrollTop);
    table.ScrollToTop(double.MaxValue);
    Assert.Equal(1, endReached);
  }

  [AvaloniaFact]
  public void TableV2UsesFixedDataGetterAndExpandedRowCallbacks()
  {
    FsusTableV2RowExpansion? expansion = null;
    IReadOnlyList<string>? expandedKeys = null;
    var table = new FsusTableV2
    {
      RowHeight = 24,
      ColumnWidth = 120,
      Overscan = 0,
      DataGetter = context => $"{context.Row.Key}:{context.Value}",
      OnRowExpand = value => expansion = value,
      OnExpandedRowsChange = value => expandedKeys = value,
    };
    table.Columns.Add(new FsusDataTableColumn("name", "Name"));
    table.FixedData.Add(FsusDataTableRow.From("fixed", new Dictionary<string, object?>
    {
      ["name"] = "Pinned",
    }));
    for (var row = 0; row < 20; row++)
    {
      table.Data.Add(FsusDataTableRow.From($"row-{row}", new Dictionary<string, object?>
      {
        ["name"] = $"Row {row}",
      }));
    }
    table.AttachResizer(new FsusAutoResizer { Viewport = new Size(120, 48) });
    table.RefreshLayout();
    table.ScrollToRow(10);

    Assert.Equal(21, table.EffectiveRowCount);
    Assert.Contains(
      table.RealizedCells,
      cell => cell.RowIndex == 0 && Equals(cell.Content, "fixed:Pinned"));

    Assert.True(table.SetRowExpanded("row-10", true));
    Assert.Equal("row-10", expansion?.Row.Key);
    Assert.True(expansion?.Expanded);
    Assert.Equal(["row-10"], expandedKeys);
    Assert.False(table.SetRowExpanded("row-10", true));

    table.DefaultExpandedRowKeys.Add("fixed");
    table.ResetExpandedRows();
    Assert.Equal(["fixed"], table.ExpandedRowKeys);
  }

  [AvaloniaFact]
  public void TableV2MapsViewportGeometryAndCacheToRealLayout()
  {
    var table = new FsusTableV2
    {
      RowCount = 100,
      ColumnCount = 10,
      RowHeight = 24,
      ColumnWidth = 100,
      ViewportWidth = 220,
      ViewportHeight = 72,
      ViewportMaxHeight = 48,
      Overscan = 0,
    };

    table.RefreshLayout();

    Assert.Equal(2, table.RealizedRowCount);
    Assert.Equal(3, table.RealizedColumnCount);
    Assert.Equal(220, table.ScrollHost.Width);
    Assert.Equal(48, table.ScrollHost.Height);

    table.AttachResizer(new FsusAutoResizer { Viewport = new Size(300, 96) });
    Assert.Equal(300, table.ViewportWidth);
    Assert.Equal(96, table.ViewportHeight);
  }

  [AvaloniaFact]
  public void TableV2SortsTypedRowsAndReportsColumnSort()
  {
    FsusTableV2Sort? sorted = null;
    var table = new FsusTableV2
    {
      OnColumnSort = value => sorted = value,
    };
    table.Columns.Add(new FsusDataTableColumn("score", "Score")
    {
      Sortable = true,
    });
    foreach (var score in new[] { 3, 1, 2 })
    {
      table.Data.Add(FsusDataTableRow.From($"row-{score}", new Dictionary<string, object?>
      {
        ["score"] = score,
      }));
    }

    Assert.True(table.SortColumn("score", FsusSortDirection.Ascending));
    Assert.Equal([1, 2, 3], table.Data.Select(row => row.GetValue("score")));
    Assert.Equal(new FsusTableV2Sort("score", FsusSortDirection.Ascending), sorted);
    Assert.Equal(sorted, table.SortBy);
    Assert.Equal(sorted, table.SortState);
    Assert.False(table.SortColumn("missing", FsusSortDirection.Descending));
  }

  [AvaloniaFact]
  public void TableV2RendersBoundedContentRegions()
  {
    var template = new FuncDataTemplate<object>((_, _) => new TextBlock());
    var table = new FsusTableV2
    {
      RowHeight = 24,
      ColumnWidth = 100,
      ViewportWidth = 200,
      ViewportHeight = 48,
      Overscan = 0,
      HeaderCellContent = template,
      RowContent = template,
      FooterContent = template,
      FooterHeight = 24,
      OverlayContent = template,
    };
    table.Columns.Add(new FsusDataTableColumn("name", "Name"));
    table.Columns.Add(new FsusDataTableColumn("score", "Score"));
    for (var row = 0; row < 20; row++)
    {
      table.Data.Add(FsusDataTableRow.From($"row-{row}", new Dictionary<string, object?>
      {
        ["name"] = $"Row {row}",
        ["score"] = row,
      }));
    }

    table.RefreshLayout();

    Assert.Equal(2, table.HeaderContentPresenterCount);
    Assert.Equal(2, table.RowContentPresenterCount);
    Assert.True(table.IsFooterContentVisible);
    Assert.True(table.IsOverlayContentVisible);
    Assert.False(table.IsEmptyContentVisible);

    var empty = new FsusTableV2
    {
      EmptyContent = template,
    };
    empty.RefreshLayout();
    Assert.True(empty.IsEmptyContentVisible);
  }

  [AvaloniaFact]
  public void TableV2ContentRegionsReceiveScopedPayloads()
  {
    var headerCells = new List<FsusTableV2HeaderCellContext>();
    FsusTableV2RowContext? row = null;
    var table = new FsusTableV2
    {
      ColumnWidth = 100,
      ViewportWidth = 200,
      ViewportHeight = 48,
      Overscan = 0,
      HeaderCellContent = new FuncDataTemplate<FsusTableV2HeaderCellContext>((context, _) =>
      {
        headerCells.Add(context);
        return new TextBlock();
      }),
      RowContent = new FuncDataTemplate<FsusTableV2RowContext>((context, _) =>
      {
        row ??= context;
        return new TextBlock();
      }),
    };
    table.HeaderHeights.Add(24);
    table.HeaderHeights.Add(36);
    table.Columns.Add(new FsusDataTableColumn("name", "Name"));
    table.Columns.Add(new FsusDataTableColumn("score", "Score"));
    table.Data.Add(FsusDataTableRow.From("row-0", new Dictionary<string, object?>
    {
      ["name"] = "Contract",
      ["score"] = 7,
    }));

    table.RefreshLayout();
    var window = new Window { Width = 240, Height = 160, Content = table };
    window.Show();
    window.Measure(new Size(240, 160));
    window.Arrange(new Rect(0, 0, 240, 160));
    Dispatcher.UIThread.RunJobs();

    var headerCell = headerCells[0];
    Assert.Equal("name", headerCell.Column.Key);
    Assert.Equal(0, headerCell.ColumnIndex);
    Assert.Equal(0, headerCell.HeaderIndex);
    Assert.Equal(2, headerCell.Columns.Count);
    Assert.Equal(100d, headerCell.Style["width"]);
    Assert.Equal(24d, headerCell.Style["height"]);
    Assert.Contains(headerCells, context =>
      context.HeaderIndex == 1 &&
      Equals(context.Style["top"], 24d) &&
      Equals(context.Style["height"], 36d));
    Assert.NotNull(row);
    Assert.Equal(["Contract", 7], row.Cells);
    Assert.Equal("row-0", row.RowData.Key);
    Assert.Equal(0, row.RowIndex);
    Assert.Equal(0, row.Depth);
    Assert.False(row.IsScrolling);
    Assert.Equal(2, row.Columns.Count);
    Assert.Equal(200d, row.Style["width"]);

    var headers = new List<FsusTableV2HeaderContext>();
    table.HeaderCellContent = null;
    table.HeaderContent = new FuncDataTemplate<FsusTableV2HeaderContext>((context, _) =>
    {
      headers.Add(context);
      return new TextBlock();
    });
    table.RefreshLayout();
    window.Measure(new Size(240, 160));
    window.Arrange(new Rect(0, 0, 240, 160));
    Dispatcher.UIThread.RunJobs();

    var header = headers[0];
    Assert.Equal(["Name", "Score"], header.Cells);
    Assert.Equal(2, header.Columns.Count);
    Assert.Equal(0, header.HeaderIndex);
    Assert.Contains(headers, context => context.HeaderIndex == 1);
    window.Close();
  }

  [AvaloniaFact]
  public async Task TableV2VirtualizesFrozenAxesNavigatesAndRejectsStaleBackgroundResults()
  {
    var table = new KeyboardTableV2
    {
      RowCount = 100_000,
      ColumnCount = 80,
      RowHeight = 32,
      ColumnWidth = 120,
      Overscan = 2,
      FrozenRowCount = 1,
      FrozenColumnCount = 1,
      LoadedRowIndexLimit = 4,
    };
    table.AttachResizer(new FsusAutoResizer { Viewport = new Size(960, 480) });
    table.RefreshLayout();
    table.ScrollToCell(50_000, 40);

    Assert.Contains(table.RealizedCells, cell => cell.RowIndex == 0);
    Assert.Contains(table.RealizedCells, cell => cell.ColumnIndex == 0);
    Assert.Contains(table.RealizedCells, cell => cell.RowIndex == 50_000 && cell.ColumnIndex == 40);
    Assert.True(await table.PressAsync(Key.Right));
    Assert.Equal(41, table.FocusedColumnIndex);

    var firstCompletion = new TaskCompletionSource<IReadOnlyList<int>>();
    var firstCanceled = false;
    var first = table.UpdateRowIndexAsync(token =>
    {
      token.Register(() =>
      {
        firstCanceled = true;
        firstCompletion.TrySetCanceled(token);
      });
      return new ValueTask<IReadOnlyList<int>>(firstCompletion.Task);
    });
    var second = await table.UpdateRowIndexAsync(_ =>
      ValueTask.FromResult<IReadOnlyList<int>>([9, 8, 7, 6, 5, 4]));

    Assert.False(await first);
    Assert.True(second);
    Assert.True(firstCanceled);
    Assert.True(table.LastBackgroundCanceled);
    Assert.Equal([9, 8, 7, 6], table.LoadedRowIndex);
    var automationUpdates = table.AutomationUpdateCount;
    table.RefreshLayout();
    Assert.Equal(automationUpdates, table.AutomationUpdateCount);
  }

  [AvaloniaFact]
  public void VirtualizationThemeVisualAccessibilityPerformanceAndPlatformBaselinesCoverStable34()
  {
    var virtualization = ReadControlTheme("Virtualization.axaml");
    foreach (var selector in new[]
    {
      "fsus|FsusVirtualList",
      "fsus|FsusAutoResizer",
      "fsus|FsusTableV2",
      "fsus|FsusVirtualListItemContainer",
      "fsus|FsusTableV2CellContainer",
    })
    {
      Assert.Contains(selector, virtualization);
    }

    Assert.Contains("FsusThemeVirtualizationSurfaceBrush", virtualization);
    Assert.Contains("FsusMotionDurationEffective", virtualization);
    Assert.Contains("fsus-virtualized", virtualization);

    var theme = ReadTheme("FsusTheme.axaml");
    Assert.Contains("Controls/Virtualization.axaml", theme);

    var visualFixture = File.ReadAllText(Path.Combine(
      RepositoryRoot(),
      "tests",
      "conformance",
      "visual",
      "fixtures",
      "visual-comparisons.json"));
    Assert.Contains("virtualization-stable34-web-avalonia", visualFixture);

    var accessibilityEvidence = File.ReadAllText(Path.Combine(
      RepositoryRoot(),
      "tests",
      "conformance",
      "accessibility",
      "automation-snapshots.json"));
    Assert.Contains("virtualization-stable34", accessibilityEvidence);

    var performanceBudgets = File.ReadAllText(Path.Combine(
      RepositoryRoot(),
      "spec",
      "components",
      "avalonia-stable-performance-budgets.json"));
    Assert.Contains("\"id\": \"virtual-list\"", performanceBudgets);
    Assert.Contains("\"id\": \"table-v2\"", performanceBudgets);

    var overrides = File.ReadAllText(Path.Combine(
      RepositoryRoot(),
      "spec",
      "platform-overrides",
      "avalonia-virtualization.yaml"));
    Assert.Contains("scroll-anchoring-avalonia-presenter", overrides);
  }

  private sealed class KeyboardVirtualList : FsusVirtualList
  {
    public ValueTask<bool> PressAsync(Key key) => HandleKeyAsync(key);
  }

  private sealed class KeyboardTableV2 : FsusTableV2
  {
    public ValueTask<bool> PressAsync(Key key) => HandleKeyAsync(key);
  }

  private static string ReadControlTheme(string fileName) =>
    File.ReadAllText(Path.Combine(
      RepositoryRoot(),
      "dotnet",
      "FsusUI.Avalonia.Themes",
      "Themes",
      "Controls",
      fileName));

  private static string ReadTheme(string fileName) =>
    File.ReadAllText(Path.Combine(
      RepositoryRoot(),
      "dotnet",
      "FsusUI.Avalonia.Themes",
      "Themes",
      fileName));

  private static string RepositoryRoot([CallerFilePath] string sourceFile = "")
  {
    var candidates = new[]
    {
      Path.GetDirectoryName(sourceFile) ?? string.Empty,
      Directory.GetCurrentDirectory(),
      AppContext.BaseDirectory,
      Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..")),
    };

    foreach (var candidate in candidates)
    {
      var directory = new DirectoryInfo(candidate);
      while (directory is not null)
      {
        if (
          Directory.Exists(Path.Combine(directory.FullName, ".git")) ||
          File.Exists(Path.Combine(directory.FullName, "dotnet", "FsusUI.Avalonia.slnx")))
        {
          return directory.FullName;
        }

        directory = directory.Parent;
      }
    }

    throw new InvalidOperationException("Could not locate repository root.");
  }
}
