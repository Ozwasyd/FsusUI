using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Controls;
using Avalonia.Controls.Templates;
using System.Globalization;

namespace FsusUI.Avalonia.Controls;

public sealed class FsusVirtualListItemContainer : ContentControl
{
  internal FsusVirtualListItemContainer(int containerId)
  {
    ContainerId = containerId;
    FsusComponentClasses.SetBaseClasses(this, "fsus-virtual-list-item");
    Focusable = true;
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.ListItem);
  }

  public int ContainerId { get; }
  public int Index { get; private set; } = -1;
  public string Key { get; private set; } = string.Empty;
  private string? lastAutomationName;
  private int lastStatusIndex = -1;

  internal void Bind(FsusVirtualListItem item, IDataTemplate? template, double size)
  {
    Index = item.Index;
    Key = item.Key;
    if (Height != size) Height = size;
    if (!ReferenceEquals(ContentTemplate, template)) ContentTemplate = template;
    if (!Equals(Content, item.Content)) Content = item.Content;
    var nextName = item.Content?.ToString() ?? item.Key;
    if (!string.Equals(lastAutomationName, nextName, StringComparison.Ordinal))
    {
      lastAutomationName = nextName;
      AutomationProperties.SetName(this, nextName);
    }
    if (lastStatusIndex != item.Index)
    {
      lastStatusIndex = item.Index;
      AutomationProperties.SetItemStatus(
        this,
        $"item {(item.Index + 1).ToString(CultureInfo.InvariantCulture)}");
    }
  }

  internal void Recycle()
  {
    Index = -1;
    Key = string.Empty;
    lastAutomationName = null;
    lastStatusIndex = -1;
    Content = null;
    ContentTemplate = null;
    DataContext = null;
    AutomationProperties.SetName(this, null);
    AutomationProperties.SetItemStatus(this, null);
  }
}

public sealed class FsusTableV2CellContainer : ContentControl
{
  internal FsusTableV2CellContainer(int containerId)
  {
    ContainerId = containerId;
    FsusComponentClasses.SetBaseClasses(this, "fsus-table-v2-cell");
    Focusable = true;
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.DataItem);
  }

  public int ContainerId { get; }
  public int RowIndex { get; private set; } = -1;
  public int ColumnIndex { get; private set; } = -1;
  private string? lastAutomationName;
  private int lastStatusRow = -1;
  private int lastStatusCol = -1;
  private int lastBoundVersion = -1;
  private double lastBoundWidth = double.NaN;
  private double lastBoundHeight = double.NaN;
  private double lastLeft = double.NaN;
  private double lastTop = double.NaN;

  internal bool IsBoundTo(
    int rowIndex,
    int columnIndex,
    int contentVersion,
    IDataTemplate? template,
    double width,
    double height) =>
    contentVersion >= 0 &&
    lastBoundVersion == contentVersion &&
    RowIndex == rowIndex &&
    ColumnIndex == columnIndex &&
    ReferenceEquals(ContentTemplate, template) &&
    lastBoundWidth == width &&
    lastBoundHeight == height;

  internal void UpdatePosition(double left, double top)
  {
    if (lastLeft != left)
    {
      lastLeft = left;
      Canvas.SetLeft(this, left);
    }
    if (lastTop != top)
    {
      lastTop = top;
      Canvas.SetTop(this, top);
    }
  }

  internal void Bind(
    int rowIndex,
    int columnIndex,
    object? content,
    IDataTemplate? template,
    double width,
    double height,
    int contentVersion = -1)
  {
    RowIndex = rowIndex;
    ColumnIndex = columnIndex;
    lastBoundVersion = contentVersion;
    lastBoundWidth = width;
    lastBoundHeight = height;
    if (Width != width) Width = width;
    if (Height != height) Height = height;
    if (!ReferenceEquals(ContentTemplate, template)) ContentTemplate = template;
    if (!Equals(Content, content)) Content = content;
    var nextName = content?.ToString() ?? $"Row {rowIndex + 1}, column {columnIndex + 1}";
    if (!string.Equals(lastAutomationName, nextName, StringComparison.Ordinal))
    {
      lastAutomationName = nextName;
      AutomationProperties.SetName(this, nextName);
    }
    if (lastStatusRow != rowIndex || lastStatusCol != columnIndex)
    {
      lastStatusRow = rowIndex;
      lastStatusCol = columnIndex;
      AutomationProperties.SetItemStatus(
        this,
        $"row {(rowIndex + 1).ToString(CultureInfo.InvariantCulture)}, column {(columnIndex + 1).ToString(CultureInfo.InvariantCulture)}");
    }
  }

  internal void Recycle()
  {
    RowIndex = -1;
    ColumnIndex = -1;
    lastAutomationName = null;
    lastStatusRow = -1;
    lastStatusCol = -1;
    lastBoundVersion = -1;
    lastBoundWidth = double.NaN;
    lastBoundHeight = double.NaN;
    lastLeft = double.NaN;
    lastTop = double.NaN;
    Content = null;
    ContentTemplate = null;
    DataContext = null;
    AutomationProperties.SetName(this, null);
    AutomationProperties.SetItemStatus(this, null);
  }
}
