using System.Collections.Frozen;
using System.Globalization;
using System.Windows.Input;
using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Automation.Provider;
using Avalonia.Controls;
using Avalonia.Controls.Metadata;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.Platform.Storage;

namespace FsusUI.Avalonia.Controls;

public class FsusFileDropEventArgs : RoutedEventArgs
{
  public FsusFileDropEventArgs(
    RoutedEvent? routedEvent,
    object? source,
    IReadOnlyList<IStorageItem> storageItems,
    IReadOnlyList<string> files,
    IReadOnlyList<IStorageItem> rejectedItems,
    IReadOnlyList<string> rejectedFiles,
    DragDropEffects dragEffects = DragDropEffects.Copy)
    : base(routedEvent, source)
  {
    StorageItems = storageItems ?? [];
    Files = files ?? [];
    RejectedItems = rejectedItems ?? [];
    RejectedFiles = rejectedFiles ?? [];
    DragEffects = dragEffects;
  }

  public FsusFileDropEventArgs(
    RoutedEvent? routedEvent,
    object? source,
    IEnumerable<IStorageItem> storageItems,
    IEnumerable<IStorageItem>? rejectedItems = null,
    DragDropEffects dragEffects = DragDropEffects.Copy)
    : base(routedEvent, source)
  {
    var accepted = Materialize(storageItems);
    var rejected = Materialize(rejectedItems);
    StorageItems = accepted.AsReadOnly();
    Files = ExtractPaths(accepted);
    RejectedItems = rejected.AsReadOnly();
    RejectedFiles = ExtractPaths(rejected);
    DragEffects = dragEffects;
  }

  public FsusFileDropEventArgs(
    RoutedEvent? routedEvent,
    object? source,
    IEnumerable<string> files,
    IEnumerable<string>? rejectedFiles = null,
    DragDropEffects dragEffects = DragDropEffects.Copy)
    : this(
      routedEvent,
      source,
      [],
      Materialize(files).AsReadOnly(),
      [],
      Materialize(rejectedFiles).AsReadOnly(),
      dragEffects)
  {
  }

  private static List<T> Materialize<T>(IEnumerable<T>? source)
  {
    if (source is null)
    {
      return [];
    }
    var list = source is ICollection<T> coll ? new List<T>(coll.Count) : new List<T>();
    foreach (var item in source)
    {
      list.Add(item);
    }
    return list;
  }

  private static IReadOnlyList<string> ExtractPaths(List<IStorageItem> items)
  {
    if (items.Count == 0)
    {
      return [];
    }
    var paths = new string[items.Count];
    for (var i = 0; i < items.Count; i += 1)
    {
      paths[i] = FsusDropZone.GetStorageItemPath(items[i]);
    }
    return paths;
  }

  public IReadOnlyList<IStorageItem> StorageItems { get; }
  public IReadOnlyList<string> Files { get; }
  public IReadOnlyList<IStorageItem> RejectedItems { get; }
  public IReadOnlyList<string> RejectedFiles { get; }
  public DragDropEffects DragEffects { get; }
}

[PseudoClasses(":dragover", ":dropped", ":disabled", ":loading", ":error")]
public class FsusDropZone : ContentControl
{
  private bool hasDropFeedback;
  private int lastAcceptedCount;
  private string? cachedAcceptsRule;
  private string[]? cachedAcceptPatterns;
  private object? lastDragDataTransfer;
  private bool lastDragHasFiles;

  public static readonly RoutedEvent<FsusFileDropEventArgs> FilesDroppedEvent =
    RoutedEvent.Register<FsusDropZone, FsusFileDropEventArgs>(
      nameof(FilesDropped),
      RoutingStrategies.Bubble);

  public static readonly RoutedEvent<FsusFileDropEventArgs> FilesRejectedEvent =
    RoutedEvent.Register<FsusDropZone, FsusFileDropEventArgs>(
      nameof(FilesRejected),
      RoutingStrategies.Bubble);

  public static readonly RoutedEvent<RoutedEventArgs> BrowseRequestedEvent =
    RoutedEvent.Register<FsusDropZone, RoutedEventArgs>(
      nameof(BrowseRequested),
      RoutingStrategies.Bubble);

  public static readonly StyledProperty<ICommand?> BrowseCommandProperty =
    AvaloniaProperty.Register<FsusDropZone, ICommand?>(nameof(BrowseCommand));

  public static readonly StyledProperty<object?> BrowseCommandParameterProperty =
    AvaloniaProperty.Register<FsusDropZone, object?>(nameof(BrowseCommandParameter));

  public static readonly StyledProperty<bool> IsBrowseEnabledProperty =
    AvaloniaProperty.Register<FsusDropZone, bool>(nameof(IsBrowseEnabled), true);

  public static readonly StyledProperty<bool> AllowMultipleProperty =
    AvaloniaProperty.Register<FsusDropZone, bool>(nameof(AllowMultiple), true);

  public static readonly StyledProperty<string?> AcceptsProperty =
    AvaloniaProperty.Register<FsusDropZone, string?>(nameof(Accepts));

  public static readonly StyledProperty<Func<IStorageItem, bool>?> ValidationPredicateProperty =
    AvaloniaProperty.Register<FsusDropZone, Func<IStorageItem, bool>?>(nameof(ValidationPredicate));

  public static readonly StyledProperty<Func<string, bool>?> PathValidationPredicateProperty =
    AvaloniaProperty.Register<FsusDropZone, Func<string, bool>?>(nameof(PathValidationPredicate));

  public static readonly StyledProperty<bool> IsDisabledProperty =
    AvaloniaProperty.Register<FsusDropZone, bool>(nameof(IsDisabled));

  public static readonly StyledProperty<bool> IsLoadingProperty =
    AvaloniaProperty.Register<FsusDropZone, bool>(nameof(IsLoading));

  public static readonly StyledProperty<bool> IsErrorProperty =
    AvaloniaProperty.Register<FsusDropZone, bool>(nameof(IsError));

  public static readonly StyledProperty<string?> ErrorMessageProperty =
    AvaloniaProperty.Register<FsusDropZone, string?>(nameof(ErrorMessage));

  public static readonly StyledProperty<bool> HasFilterErrorProperty =
    AvaloniaProperty.Register<FsusDropZone, bool>(nameof(HasFilterError));

  public static readonly StyledProperty<string?> FilterErrorMessageProperty =
    AvaloniaProperty.Register<FsusDropZone, string?>(nameof(FilterErrorMessage));

  public static readonly StyledProperty<bool> IsDragOverProperty =
    AvaloniaProperty.Register<FsusDropZone, bool>(nameof(IsDragOver));

  public static readonly StyledProperty<string?> InstructionProperty =
    AvaloniaProperty.Register<FsusDropZone, string?>(nameof(Instruction));

  public static readonly StyledProperty<object?> InstructionContentProperty =
    AvaloniaProperty.Register<FsusDropZone, object?>(nameof(InstructionContent));

  public static readonly StyledProperty<string?> HelpTextProperty =
    AvaloniaProperty.Register<FsusDropZone, string?>(nameof(HelpText));

  public static readonly StyledProperty<object?> HelpContentProperty =
    AvaloniaProperty.Register<FsusDropZone, object?>(nameof(HelpContent));

  public static readonly StyledProperty<string?> AccessibleNameProperty =
    AvaloniaProperty.Register<FsusDropZone, string?>(nameof(AccessibleName));

  public static readonly StyledProperty<FsusComponentSize> SizeProperty =
    AvaloniaProperty.Register<FsusDropZone, FsusComponentSize>(
      nameof(Size),
      FsusComponentSize.Md);

  public event EventHandler<FsusFileDropEventArgs> FilesDropped
  {
    add => AddHandler(FilesDroppedEvent, value);
    remove => RemoveHandler(FilesDroppedEvent, value);
  }

  public event EventHandler<FsusFileDropEventArgs> FilesRejected
  {
    add => AddHandler(FilesRejectedEvent, value);
    remove => RemoveHandler(FilesRejectedEvent, value);
  }

  public event EventHandler<RoutedEventArgs> BrowseRequested
  {
    add => AddHandler(BrowseRequestedEvent, value);
    remove => RemoveHandler(BrowseRequestedEvent, value);
  }

  public FsusDropZone()
  {
    FsusComponentClasses.SetBaseClasses(this, "fsus-drop-zone");
    Focusable = true;
    DragDrop.SetAllowDrop(this, true);

    AddHandler(DragDrop.DragEnterEvent, OnDragEnter);
    AddHandler(DragDrop.DragOverEvent, OnDragOver);
    AddHandler(DragDrop.DragLeaveEvent, OnDragLeave);
    AddHandler(DragDrop.DropEvent, OnDrop);

    SyncClasses();
    SyncAutomation();
  }

  public ICommand? BrowseCommand
  {
    get => GetValue(BrowseCommandProperty);
    set => SetValue(BrowseCommandProperty, value);
  }

  public object? BrowseCommandParameter
  {
    get => GetValue(BrowseCommandParameterProperty);
    set => SetValue(BrowseCommandParameterProperty, value);
  }

  public bool IsBrowseEnabled
  {
    get => GetValue(IsBrowseEnabledProperty);
    set => SetValue(IsBrowseEnabledProperty, value);
  }

  public bool AllowMultiple
  {
    get => GetValue(AllowMultipleProperty);
    set => SetValue(AllowMultipleProperty, value);
  }

  public string? Accepts
  {
    get => GetValue(AcceptsProperty);
    set => SetValue(AcceptsProperty, value);
  }

  public Func<IStorageItem, bool>? ValidationPredicate
  {
    get => GetValue(ValidationPredicateProperty);
    set => SetValue(ValidationPredicateProperty, value);
  }

  public Func<string, bool>? PathValidationPredicate
  {
    get => GetValue(PathValidationPredicateProperty);
    set => SetValue(PathValidationPredicateProperty, value);
  }

  public bool IsDisabled
  {
    get => GetValue(IsDisabledProperty);
    set => SetValue(IsDisabledProperty, value);
  }

  public bool IsLoading
  {
    get => GetValue(IsLoadingProperty);
    set => SetValue(IsLoadingProperty, value);
  }

  public bool IsError
  {
    get => GetValue(IsErrorProperty);
    set => SetValue(IsErrorProperty, value);
  }

  public string? ErrorMessage
  {
    get => GetValue(ErrorMessageProperty);
    set => SetValue(ErrorMessageProperty, value);
  }

  public bool HasFilterError
  {
    get => GetValue(HasFilterErrorProperty);
    set => SetValue(HasFilterErrorProperty, value);
  }

  public string? FilterErrorMessage
  {
    get => GetValue(FilterErrorMessageProperty);
    set => SetValue(FilterErrorMessageProperty, value);
  }

  public bool IsDragOver
  {
    get => GetValue(IsDragOverProperty);
    private set => SetValue(IsDragOverProperty, value);
  }

  public bool SetExternalDragOver(bool isDragOver)
  {
    if (isDragOver)
    {
      if (IsDisabled || !IsEnabled || IsLoading)
      {
        return false;
      }

      ResetDropResult();
      IsDragOver = true;
      SyncClasses();
      SyncAutomation();
      return true;
    }

    IsDragOver = false;
    SyncClasses();
    SyncAutomation();
    return true;
  }

  public string? Instruction
  {
    get => GetValue(InstructionProperty);
    set => SetValue(InstructionProperty, value);
  }

  public object? InstructionContent
  {
    get => GetValue(InstructionContentProperty);
    set => SetValue(InstructionContentProperty, value);
  }

  public string? HelpText
  {
    get => GetValue(HelpTextProperty);
    set => SetValue(HelpTextProperty, value);
  }

  public object? HelpContent
  {
    get => GetValue(HelpContentProperty);
    set => SetValue(HelpContentProperty, value);
  }

  public string? AccessibleName
  {
    get => GetValue(AccessibleNameProperty);
    set => SetValue(AccessibleNameProperty, value);
  }

  public FsusComponentSize Size
  {
    get => GetValue(SizeProperty);
    set => SetValue(SizeProperty, value);
  }

  public bool RequestBrowse()
  {
    if (IsDisabled || !IsEnabled || IsLoading || !IsBrowseEnabled)
    {
      return false;
    }

    if (BrowseCommand?.CanExecute(BrowseCommandParameter) == true)
    {
      BrowseCommand.Execute(BrowseCommandParameter);
    }

    var args = new RoutedEventArgs(BrowseRequestedEvent, this);
    RaiseEvent(args);
    return true;
  }

  public void HandleDrop(IEnumerable<IStorageItem> items)
  {
    if (items is null or IStorageItem[] { Length: 0 } || !CanHandleDrop())
      return;

    var itemList = new List<IStorageItem>();
    foreach (var item in items)
      itemList.Add(item);
    if (itemList.Count == 0)
      return;

    ResetDropResult();
    var accepted = new List<(IStorageItem Item, string Path)>();
    var rejected = new List<(IStorageItem Item, string? Path)>();
    for (var i = 0; i < itemList.Count; i += 1)
    {
      var item = itemList[i];
      if (IsItemAccepted(item, out var resolvedPath))
      {
        accepted.Add((item, resolvedPath!));
      }
      else
      {
        rejected.Add((item, resolvedPath));
      }
    }

    if (!AllowMultiple && accepted.Count > 1)
    {
      for (var index = 1; index < accepted.Count; index++)
      {
        rejected.Add((accepted[index].Item, accepted[index].Path));
      }

      accepted.RemoveRange(1, accepted.Count - 1);
      HasFilterError = true;
      FilterErrorMessage = "Only a single file is accepted.";
    }

    var acceptedItems = new IStorageItem[accepted.Count];
    var acceptedPaths = new string[accepted.Count];
    for (var i = 0; i < accepted.Count; i += 1)
    {
      acceptedItems[i] = accepted[i].Item;
      acceptedPaths[i] = accepted[i].Path;
    }

    var rejectedItems = new IStorageItem[rejected.Count];
    var rejectedPaths = new string[rejected.Count];
    for (var i = 0; i < rejected.Count; i += 1)
    {
      rejectedItems[i] = rejected[i].Item;
      rejectedPaths[i] = rejected[i].Path ?? GetStorageItemPath(rejected[i].Item);
    }

    if (rejected.Count > 0)
    {
      HasFilterError = true;
      if (string.IsNullOrEmpty(FilterErrorMessage))
      {
        var names = new string?[rejected.Count];
        for (var i = 0; i < rejected.Count; i += 1)
        {
          names[i] = rejected[i].Item.Name;
        }
        var rejectedNames = string.Join(", ", names);
        FilterErrorMessage = $"Files [{rejectedNames}] were rejected. Accepted formats: {Accepts ?? "All"}.";
      }

      RaiseEvent(new FsusFileDropEventArgs(
        FilesRejectedEvent, this, acceptedItems, acceptedPaths, rejectedItems, rejectedPaths));
    }

    if (accepted.Count > 0)
    {
      RaiseEvent(new FsusFileDropEventArgs(
        FilesDroppedEvent, this, acceptedItems, acceptedPaths, rejectedItems, rejectedPaths));
    }

    SetDropResult(accepted.Count, rejected.Count);
    IsDragOver = false;
    SyncClasses();
    SyncAutomation();
  }

  public void HandleDrop(IEnumerable<string> filePaths)
  {
    if (filePaths is null or string[] { Length: 0 } || !CanHandleDrop())
      return;

    var pathList = new List<string>();
    foreach (var path in filePaths)
    {
      if (!string.IsNullOrWhiteSpace(path))
        pathList.Add(path);
    }
    if (pathList.Count == 0)
      return;

    ResetDropResult();
    var accepted = new List<string>();
    var rejected = new List<string>();
    for (var i = 0; i < pathList.Count; i += 1)
    {
      var path = pathList[i];
      (IsPathAccepted(path) ? accepted : rejected).Add(path);
    }

    CompleteDrop(
      accepted, rejected, System.IO.Path.GetFileName,
      static (zone, routedEvent, valid, invalid) => new FsusFileDropEventArgs(
        routedEvent, zone, valid.AsReadOnly(), invalid.AsReadOnly()));
  }

  private bool CanHandleDrop() => !IsDisabled && IsEnabled && !IsLoading;

  private void CompleteDrop<T>(
    List<T> accepted,
    List<T> rejected,
    Func<T, string?> getName,
    Func<FsusDropZone, RoutedEvent<FsusFileDropEventArgs>, List<T>, List<T>, FsusFileDropEventArgs> createArgs)
  {
    if (!AllowMultiple && accepted.Count > 1)
    {
      for (var index = 1; index < accepted.Count; index++)
      {
        rejected.Add(accepted[index]);
      }

      accepted.RemoveRange(1, accepted.Count - 1);
      HasFilterError = true;
      FilterErrorMessage = "Only a single file is accepted.";
    }

    if (rejected.Count > 0)
    {
      HasFilterError = true;
      if (string.IsNullOrEmpty(FilterErrorMessage))
      {
        var names = new string?[rejected.Count];
        for (var i = 0; i < rejected.Count; i += 1)
        {
          names[i] = getName(rejected[i]);
        }
        var rejectedNames = string.Join(", ", names);
        FilterErrorMessage = $"Files [{rejectedNames}] were rejected. Accepted formats: {Accepts ?? "All"}.";
      }

      RaiseEvent(createArgs(this, FilesRejectedEvent, accepted, rejected));
    }

    if (accepted.Count > 0)
    {
      RaiseEvent(createArgs(this, FilesDroppedEvent, accepted, rejected));
    }

    SetDropResult(accepted.Count, rejected.Count);
    IsDragOver = false;
    SyncClasses();
    SyncAutomation();
  }

  public static string GetStorageItemPath(IStorageItem item)
  {
    try
    {
      var localPath = StorageProviderExtensions.TryGetLocalPath(item);
      if (!string.IsNullOrEmpty(localPath))
      {
        return localPath;
      }
    }
    catch
    {
      // Ignored for non-filesystem items
    }

    if (item.Path is not null)
    {
      return item.Path.IsAbsoluteUri && item.Path.IsFile
        ? item.Path.LocalPath
        : item.Path.ToString();
    }

    return item.Name;
  }

  public static bool MatchesAccept(string fileName, string filePath, string acceptRule)
  {
    if (string.IsNullOrWhiteSpace(acceptRule))
    {
      return true;
    }

    var patterns = acceptRule
      .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
    return MatchesAcceptPatterns(fileName, filePath, patterns);
  }

  private string[]? ResolveCachedAcceptPatterns()
  {
    var rule = Accepts;
    if (string.IsNullOrWhiteSpace(rule))
    {
      cachedAcceptsRule = null;
      cachedAcceptPatterns = null;
      return null;
    }
    if (!string.Equals(cachedAcceptsRule, rule, StringComparison.Ordinal) || cachedAcceptPatterns is null)
    {
      cachedAcceptsRule = rule;
      cachedAcceptPatterns = rule.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
    }
    return cachedAcceptPatterns;
  }

  private static bool MatchesAcceptPatterns(string fileName, string filePath, string[] patterns)
  {
    var extension = System.IO.Path.GetExtension(fileName);
    if (string.IsNullOrEmpty(extension))
      extension = System.IO.Path.GetExtension(filePath);

    for (var i = 0; i < patterns.Length; i += 1)
    {
      var pattern = patterns[i];
      if (pattern.Length == 0) continue;
      if (pattern[0] == '.')
      {
        if (string.Equals(extension, pattern, StringComparison.OrdinalIgnoreCase))
        {
          return true;
        }
      }
      else if (pattern.EndsWith("/*", StringComparison.OrdinalIgnoreCase))
      {
        if (MatchesMimeCategory(extension, pattern.AsSpan(0, pattern.Length - 2)))
        {
          return true;
        }
      }
      else if (pattern.Contains('/'))
      {
        if (MatchesExactMime(extension, pattern))
        {
          return true;
        }
      }
      else if (extension.Length == pattern.Length + 1 &&
        extension[0] == '.' &&
        extension.AsSpan(1).Equals(pattern.AsSpan(), StringComparison.OrdinalIgnoreCase))
      {
        return true;
      }
    }

    return false;
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (change.Property == IsDisabledProperty ||
        change.Property == IsEnabledProperty ||
        change.Property == IsLoadingProperty ||
        change.Property == IsErrorProperty ||
        change.Property == ErrorMessageProperty ||
        change.Property == HasFilterErrorProperty ||
        change.Property == FilterErrorMessageProperty ||
        change.Property == IsDragOverProperty ||
        change.Property == AllowMultipleProperty ||
        change.Property == SizeProperty ||
        change.Property == InstructionProperty ||
        change.Property == InstructionContentProperty ||
        change.Property == HelpTextProperty ||
        change.Property == HelpContentProperty ||
        change.Property == AccessibleNameProperty ||
        change.Property == AcceptsProperty)
    {
      if (change.Property == IsDisabledProperty)
      {
        Focusable = !IsDisabled && IsEnabled;
      }

      if (
        change.Property != IsDragOverProperty &&
        IsDragOver &&
        (IsDisabled || !IsEnabled || IsLoading)
      )
      {
        IsDragOver = false;
      }

      SyncClasses();
      SyncAutomation();
    }
  }

  protected override void OnDetachedFromVisualTree(VisualTreeAttachmentEventArgs e)
  {
    base.OnDetachedFromVisualTree(e);
    lastDragDataTransfer = null;
    lastDragHasFiles = false;

    if (IsDragOver)
    {
      IsDragOver = false;
    }
  }

  protected override AutomationPeer OnCreateAutomationPeer() =>
    new DropZoneAutomationPeer(this);

  protected override void OnKeyDown(KeyEventArgs e)
  {
    base.OnKeyDown(e);

    if (!e.Handled && IsBrowseEnabled && !IsDisabled && IsEnabled && !IsLoading)
    {
      if (e.Key is Key.Enter or Key.Space)
      {
        if (RequestBrowse())
        {
          e.Handled = true;
        }
      }
    }
  }

  protected override void OnPointerPressed(PointerPressedEventArgs e)
  {
    base.OnPointerPressed(e);

    if (!e.Handled && IsBrowseEnabled && !IsDisabled && IsEnabled && !IsLoading)
    {
      var point = e.GetCurrentPoint(this);
      if (point.Properties.IsLeftButtonPressed)
      {
        RequestBrowse();
        e.Handled = true;
      }
    }
  }

  protected override void OnPointerEntered(PointerEventArgs e)
  {
    base.OnPointerEntered(e);
    FsusComponentClasses.Ensure(this, "fsus-pointerover", true);
  }

  protected override void OnPointerExited(PointerEventArgs e)
  {
    base.OnPointerExited(e);
    FsusComponentClasses.Ensure(this, "fsus-pointerover", false);
  }

  private bool DragTransferHasFiles(DragEventArgs e)
  {
    var transfer = e.DataTransfer;
    if (ReferenceEquals(lastDragDataTransfer, transfer))
    {
      return lastDragHasFiles;
    }
    var files = transfer.TryGetFiles();
    var hasFiles = files is not null && files.Length > 0;
    lastDragDataTransfer = transfer;
    lastDragHasFiles = hasFiles;
    return hasFiles;
  }

  private void OnDragEnter(object? sender, DragEventArgs e)
  {
    if (IsDisabled || !IsEnabled || IsLoading)
    {
      e.DragEffects = DragDropEffects.None;
      e.Handled = true;
      return;
    }

    if (DragTransferHasFiles(e))
    {
      ResetDropResult();
      e.DragEffects = DragDropEffects.Copy;
      IsDragOver = true;
      SyncClasses();
      SyncAutomation();
      e.Handled = true;
    }
    else
    {
      e.DragEffects = DragDropEffects.None;
    }
  }

  private void OnDragOver(object? sender, DragEventArgs e)
  {
    if (IsDisabled || !IsEnabled || IsLoading)
    {
      e.DragEffects = DragDropEffects.None;
      e.Handled = true;
      return;
    }

    if (DragTransferHasFiles(e))
    {
      e.DragEffects = DragDropEffects.Copy;
      if (!IsDragOver)
      {
        IsDragOver = true;
        SyncClasses();
        SyncAutomation();
      }
      e.Handled = true;
    }
    else
    {
      e.DragEffects = DragDropEffects.None;
    }
  }

  private void OnDragLeave(object? sender, DragEventArgs e)
  {
    lastDragDataTransfer = null;
    lastDragHasFiles = false;
    if (IsDragOver)
    {
      IsDragOver = false;
      SyncClasses();
      SyncAutomation();
    }
  }

  private void OnDrop(object? sender, DragEventArgs e)
  {
    lastDragDataTransfer = null;
    lastDragHasFiles = false;
    if (IsDragOver)
    {
      IsDragOver = false;
      SyncClasses();
      SyncAutomation();
    }

    if (IsDisabled || !IsEnabled || IsLoading)
    {
      e.DragEffects = DragDropEffects.None;
      e.Handled = true;
      return;
    }

    var files = e.DataTransfer.TryGetFiles();
    if (files is not null && files.Length > 0)
    {
      e.DragEffects = DragDropEffects.Copy;
      HandleDrop(files);
      e.Handled = true;
    }
  }

  private bool IsItemAccepted(IStorageItem item, out string? localPath)
  {
    if (item is not IStorageFile)
    {
      localPath = null;
      return false;
    }

    localPath = GetStorageItemPath(item);
    try
    {
      if (ValidationPredicate is not null && !ValidationPredicate(item))
      {
        return false;
      }

      if (PathValidationPredicate is not null && !PathValidationPredicate(localPath))
      {
        return false;
      }
    }
    catch
    {
      FilterErrorMessage = "File validation failed.";
      return false;
    }

    var patterns = ResolveCachedAcceptPatterns();
    if (patterns is null)
    {
      return true;
    }

    return MatchesAcceptPatterns(item.Name, localPath, patterns);
  }

  private bool IsPathAccepted(string path)
  {
    try
    {
      if (PathValidationPredicate is not null && !PathValidationPredicate(path))
      {
        return false;
      }
    }
    catch
    {
      FilterErrorMessage = "File validation failed.";
      return false;
    }

    var patterns = ResolveCachedAcceptPatterns();
    if (patterns is null)
    {
      return true;
    }

    return MatchesAcceptPatterns(System.IO.Path.GetFileName(path), path, patterns);
  }

  private static readonly FrozenSet<string> ImageExtensions = new[]
  {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".ico", ".tiff", ".tif", ".heic", ".avif",
  }.ToFrozenSet(StringComparer.OrdinalIgnoreCase);
  private static readonly FrozenSet<string> VideoExtensions = new[]
  {
    ".mp4", ".webm", ".mov", ".avi", ".mkv", ".flv", ".wmv", ".m4v",
  }.ToFrozenSet(StringComparer.OrdinalIgnoreCase);
  private static readonly FrozenSet<string> AudioExtensions = new[]
  {
    ".mp3", ".wav", ".ogg", ".m4a", ".flac", ".aac", ".wma",
  }.ToFrozenSet(StringComparer.OrdinalIgnoreCase);
  private static readonly FrozenSet<string> TextExtensions = new[]
  {
    ".txt", ".csv", ".tsv", ".md", ".json", ".xml", ".html", ".css", ".js", ".ts", ".yaml", ".yml", ".log",
  }.ToFrozenSet(StringComparer.OrdinalIgnoreCase);

  private static bool MatchesMimeCategory(string extension, ReadOnlySpan<char> category)
  {
    if (category.Equals("image", StringComparison.OrdinalIgnoreCase)) return ImageExtensions.Contains(extension);
    if (category.Equals("video", StringComparison.OrdinalIgnoreCase)) return VideoExtensions.Contains(extension);
    if (category.Equals("audio", StringComparison.OrdinalIgnoreCase)) return AudioExtensions.Contains(extension);
    if (category.Equals("text", StringComparison.OrdinalIgnoreCase)) return TextExtensions.Contains(extension);
    return false;
  }

  private static bool MatchesExactMime(string extension, string mimeType)
  {
    if (mimeType.Equals("application/pdf", StringComparison.OrdinalIgnoreCase)) return extension.Equals(".pdf", StringComparison.OrdinalIgnoreCase);
    if (mimeType.Equals("application/json", StringComparison.OrdinalIgnoreCase)) return extension.Equals(".json", StringComparison.OrdinalIgnoreCase);
    if (mimeType.Equals("application/zip", StringComparison.OrdinalIgnoreCase))
      return extension.Equals(".zip", StringComparison.OrdinalIgnoreCase) || extension.Equals(".tar", StringComparison.OrdinalIgnoreCase) || extension.Equals(".gz", StringComparison.OrdinalIgnoreCase) || extension.Equals(".7z", StringComparison.OrdinalIgnoreCase);
    if (mimeType.Equals("application/xml", StringComparison.OrdinalIgnoreCase) || mimeType.Equals("text/xml", StringComparison.OrdinalIgnoreCase))
      return extension.Equals(".xml", StringComparison.OrdinalIgnoreCase);
    if (mimeType.Equals("text/plain", StringComparison.OrdinalIgnoreCase))
      return extension.Equals(".txt", StringComparison.OrdinalIgnoreCase) || extension.Equals(".log", StringComparison.OrdinalIgnoreCase);
    if (mimeType.Equals("text/csv", StringComparison.OrdinalIgnoreCase)) return extension.Equals(".csv", StringComparison.OrdinalIgnoreCase);
    if (mimeType.Equals("text/html", StringComparison.OrdinalIgnoreCase))
      return extension.Equals(".html", StringComparison.OrdinalIgnoreCase) || extension.Equals(".htm", StringComparison.OrdinalIgnoreCase);
    if (mimeType.Equals("image/png", StringComparison.OrdinalIgnoreCase)) return extension.Equals(".png", StringComparison.OrdinalIgnoreCase);
    if (mimeType.Equals("image/jpeg", StringComparison.OrdinalIgnoreCase))
      return extension.Equals(".jpg", StringComparison.OrdinalIgnoreCase) || extension.Equals(".jpeg", StringComparison.OrdinalIgnoreCase);
    if (mimeType.Equals("image/gif", StringComparison.OrdinalIgnoreCase)) return extension.Equals(".gif", StringComparison.OrdinalIgnoreCase);
    if (mimeType.Equals("image/webp", StringComparison.OrdinalIgnoreCase)) return extension.Equals(".webp", StringComparison.OrdinalIgnoreCase);
    if (mimeType.Equals("image/svg+xml", StringComparison.OrdinalIgnoreCase)) return extension.Equals(".svg", StringComparison.OrdinalIgnoreCase);
    return false;
  }

  private void SyncClasses()
  {
    FsusComponentClasses.SyncSize(this, Size);
    FsusComponentClasses.Ensure(this, "fsus-dragover", IsDragOver);
    FsusComponentClasses.Ensure(this, "fsus-drag-over", IsDragOver);
    FsusComponentClasses.Ensure(this, "fsus-dropped", hasDropFeedback);
    FsusComponentClasses.Ensure(this, "fsus-disabled", IsDisabled || !IsEnabled);
    FsusComponentClasses.Ensure(this, "fsus-loading", IsLoading);
    FsusComponentClasses.Ensure(this, "fsus-has-error", IsError || !string.IsNullOrWhiteSpace(ErrorMessage));
    FsusComponentClasses.Ensure(this, "fsus-filter-error", HasFilterError);
    FsusComponentClasses.Ensure(this, "fsus-single", !AllowMultiple);
    FsusComponentClasses.Ensure(this, "fsus-multiple", AllowMultiple);
    FsusComponentClasses.Ensure(this, "fsus-has-instruction-content", InstructionContent is not null);
    FsusComponentClasses.Ensure(this, "fsus-has-help-content", HelpContent is not null);

    PseudoClasses.Set(":dragover", IsDragOver);
    PseudoClasses.Set(":dropped", hasDropFeedback);
    PseudoClasses.Set(":loading", IsLoading);
    PseudoClasses.Set(":error", IsError || HasFilterError);
    PseudoClasses.Set(":disabled", IsDisabled || !IsEnabled);
  }

  private void SyncAutomation()
  {
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Group);
    AutomationProperties.SetLiveSetting(this, AutomationLiveSetting.Polite);

    var name = !string.IsNullOrWhiteSpace(AccessibleName)
      ? AccessibleName
      : !string.IsNullOrWhiteSpace(Instruction)
        ? Instruction
        : "File drop zone";
    AutomationProperties.SetName(this, name);

    var help = !string.IsNullOrWhiteSpace(HelpText)
      ? HelpText
      : !string.IsNullOrWhiteSpace(ErrorMessage)
        ? ErrorMessage
        : !string.IsNullOrWhiteSpace(FilterErrorMessage)
          ? FilterErrorMessage
          : !string.IsNullOrWhiteSpace(Accepts)
            ? $"Accepts: {Accepts}"
            : string.Empty;
    AutomationProperties.SetHelpText(this, help);

    var status = IsDisabled || !IsEnabled
      ? "disabled"
      : IsLoading
        ? "loading"
        : HasFilterError
          ? $"rejected: {FilterErrorMessage ?? "filter error"}"
          : IsError || !string.IsNullOrWhiteSpace(ErrorMessage)
            ? $"error: {ErrorMessage ?? "error"}"
            : IsDragOver
              ? "dragover"
              : hasDropFeedback
                ? $"dropped: {lastAcceptedCount.ToString(CultureInfo.InvariantCulture)} accepted"
                : "ready";
    AutomationProperties.SetItemStatus(this, status);
  }

  private void ResetDropResult()
  {
    hasDropFeedback = false;
    lastAcceptedCount = 0;
    HasFilterError = false;
    FilterErrorMessage = null;
  }

  private void SetDropResult(int acceptedCount, int rejectedCount)
  {
    lastAcceptedCount = acceptedCount;
    hasDropFeedback = acceptedCount > 0 && rejectedCount == 0;
  }

  private sealed class DropZoneAutomationPeer(FsusDropZone owner)
    : ControlAutomationPeer(owner), IInvokeProvider
  {
    protected override bool IsEnabledCore() =>
      owner.IsEnabled && !owner.IsDisabled && !owner.IsLoading;

    public void Invoke() => owner.RequestBrowse();
  }
}
