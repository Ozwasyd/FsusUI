using Avalonia;
using Avalonia.Controls;
using FsusUI.Avalonia.Overlay;
using System.Buffers;
using System.Buffers.Text;
using System.Text;

namespace FsusUI.Avalonia.Controls;

public enum FsusWebViewContextMenuOrigin
{
  Pointer,
  Keyboard,
}

[Flags]
public enum FsusWebViewEditCapabilities
{
  None = 0,
  Cut = 1 << 0,
  Copy = 1 << 1,
  Paste = 1 << 2,
  RichCopy = 1 << 3,
  HtmlCopy = 1 << 4,
  PlainTextPaste = 1 << 5,
  InsertParagraph = 1 << 6,
  RichEdit = 1 << 7,
}

public enum FsusWebViewContextCommand
{
  Cut,
  Copy,
  Paste,
  RichCopy,
  CopyHtml,
  PastePlainText,
  InsertParagraph,
  ReplaceWord,
  AddToDictionary,
  UseNativeMenu,
}

public enum FsusWebViewCommandStatus
{
  Succeeded,
  Unsupported,
  Rejected,
  InvalidBackendResult,
}

public enum FsusWebViewPlatform
{
  Unknown,
  Windows,
  Linux,
  MacOS,
}

public enum FsusWebViewPrintTheme
{
  Light,
  Dark,
}

public sealed record FsusWebViewViewportPoint(double X, double Y)
{
  public bool IsValid =>
    double.IsFinite(X) &&
    double.IsFinite(Y) &&
    X >= 0 &&
    Y >= 0;
}

public sealed record FsusWebViewSpellingSuggestion(
  string Replacement,
  string AccessibleName);

public sealed record FsusWebViewContextMenuRequest
{
  public required FsusWebViewContextMenuOrigin Origin { get; init; }
  public required FsusWebViewViewportPoint ViewportPoint { get; init; }
  public bool IsEditable { get; init; }
  public bool HasSelection { get; init; }
  public bool IsImageContent { get; init; }
  public FsusWebViewEditCapabilities EditCapabilities { get; init; }
  public string? MisspelledWord { get; init; }
  public IReadOnlyList<FsusWebViewSpellingSuggestion> SpellingSuggestions { get; init; } =
    Array.Empty<FsusWebViewSpellingSuggestion>();
  public bool NativeMenuFallbackAvailable { get; init; }
}

public sealed class FsusWebViewContextMenuRequestedEventArgs(
  FsusWebViewContextMenuRequest request) : EventArgs
{
  public FsusWebViewContextMenuRequest Request { get; } = request;
}

public sealed record FsusWebViewContextCommandRequest
{
  public required FsusWebViewContextCommand Command { get; init; }
  public string? Replacement { get; init; }
  public FsusWebViewViewportPoint? ViewportPoint { get; init; }
}

public sealed record FsusWebViewCommandResult(
  FsusWebViewCommandStatus Status,
  string? Detail = null)
{
  public bool Succeeded => Status == FsusWebViewCommandStatus.Succeeded;

  public static FsusWebViewCommandResult Unsupported(string detail) =>
    new(FsusWebViewCommandStatus.Unsupported, detail);
}

public sealed record FsusWebViewCapabilities
{
  public required FsusWebViewPlatform Platform { get; init; }
  public bool SpellingSuggestions { get; init; }
  public bool ReplaceWord { get; init; }
  public bool AddToDictionary { get; init; }
  public bool NativeContextMenu { get; init; }
  public bool DeveloperTools { get; init; }
  public bool TaggedPdf { get; init; }
  public bool DocumentOutline { get; init; }
}

public sealed record FsusWebViewPdfExportOptions
{
  public bool GenerateTaggedPdf { get; init; }
  public bool GenerateDocumentOutline { get; init; }
  public FsusWebViewPrintTheme Theme { get; init; } = FsusWebViewPrintTheme.Light;
  public bool PrintBackgrounds { get; init; } = true;
}

public sealed record FsusWebViewDocumentOutlineNode
{
  public required string Title { get; init; }
  public required int HeadingLevel { get; init; }
  public required string Destination { get; init; }
  public IReadOnlyList<FsusWebViewDocumentOutlineNode> Children { get; init; } =
    Array.Empty<FsusWebViewDocumentOutlineNode>();
}

public sealed record FsusWebViewPdfExportResult
{
  public required FsusWebViewCommandStatus Status { get; init; }
  public bool TaggedPdfApplied { get; init; }
  public bool DocumentOutlineApplied { get; init; }
  public bool DestinationLeftOpen { get; init; } = true;
  public long BytesWritten { get; init; }
  public IReadOnlyList<FsusWebViewDocumentOutlineNode> Outline { get; init; } =
    Array.Empty<FsusWebViewDocumentOutlineNode>();
  public string? Detail { get; init; }
}

public sealed record FsusWebViewContextMenuLabels
{
  public string AccessibleName { get; init; } = "Editor actions";
  public string Cut { get; init; } = "Cut";
  public string Copy { get; init; } = "Copy";
  public string Paste { get; init; } = "Paste";
  public string RichCopy { get; init; } = "Copy with formatting";
  public string CopyHtml { get; init; } = "Copy HTML";
  public string PastePlainText { get; init; } = "Paste as plain text";
  public string InsertParagraph { get; init; } = "Insert paragraph";
  public string AddToDictionary { get; init; } = "Add to dictionary";
  public string UseNativeMenu { get; init; } = "Show system spelling menu";
}

public interface IFsusWebViewBackendAdapter
{
  FsusWebViewCapabilities Capabilities { get; }
  event EventHandler<FsusWebViewContextMenuRequestedEventArgs>? ContextMenuRequested;

  ValueTask<FsusWebViewCommandResult> ExecuteContextCommandAsync(
    FsusWebViewContextCommandRequest request,
    CancellationToken cancellationToken = default);

  ValueTask<FsusWebViewCommandResult> OpenDeveloperToolsAsync(
    CancellationToken cancellationToken = default);

  ValueTask<FsusWebViewPdfExportResult> ExportPdfAsync(
    FsusWebViewPdfExportOptions options,
    Stream destination,
    CancellationToken cancellationToken = default);
}

public sealed class FsusWebViewAdapter : IDisposable
{
  private const string ActionPrefix = "fsus-webview:";
  private readonly IFsusWebViewBackendAdapter backend;
  private readonly Dictionary<string, FsusWebViewContextCommandRequest> menuCommands = [];
  private FsusContextMenu? currentMenu;
  private FsusWebViewViewportPoint? currentViewportPoint;
  private bool disposed;

  public FsusWebViewAdapter(IFsusWebViewBackendAdapter backend)
  {
    this.backend = backend ?? throw new ArgumentNullException(nameof(backend));
    backend.ContextMenuRequested += OnBackendContextMenuRequested;
  }

  public event EventHandler<FsusWebViewContextMenuRequestedEventArgs>? ContextMenuRequested;
  public event EventHandler<FsusWebViewCommandResult>? ContextCommandCompleted;

  public FsusWebViewCapabilities Capabilities => backend.Capabilities;

  public FsusOverlayEntry OpenContextMenu(
    FsusOverlayHost host,
    FsusContextMenu menu,
    FsusWebViewContextMenuRequest request,
    Control invoker,
    FsusWebViewContextMenuLabels? labels = null)
  {
    ObjectDisposedException.ThrowIf(disposed, this);
    ArgumentNullException.ThrowIfNull(host);
    ArgumentNullException.ThrowIfNull(menu);
    ArgumentNullException.ThrowIfNull(request);
    ArgumentNullException.ThrowIfNull(invoker);
    if (!request.ViewportPoint.IsValid)
    {
      throw new ArgumentOutOfRangeException(
        nameof(request),
        "Context-menu viewport coordinates must be finite and non-negative.");
    }

    if (currentMenu is not null)
    {
      currentMenu.ItemActivated -= OnMenuItemActivated;
    }

    currentMenu = menu;
    currentViewportPoint = request.ViewportPoint;
    labels ??= new FsusWebViewContextMenuLabels();
    menu.AccessibleName = labels.AccessibleName;
    menu.Items.Clear();
    menuCommands.Clear();
    AddSpellingEntries(menu, request, labels);
    AddEditingEntries(menu, request, labels);
    AddNativeFallback(menu, request, labels);
    NormalizeSeparators(menu);
    menu.ItemActivated += OnMenuItemActivated;

    var source = request.Origin == FsusWebViewContextMenuOrigin.Keyboard
      ? FsusTreeInteractionSource.Keyboard
      : FsusTreeInteractionSource.Pointer;
    return menu.Open(host, new FsusContextMenuRequest(
      "webview-editable-content",
      source,
      new Rect(request.ViewportPoint.X, request.ViewportPoint.Y, 1, 1),
      invoker));
  }

  public ValueTask<FsusWebViewCommandResult> ExecuteContextCommandAsync(
    FsusWebViewContextCommandRequest request,
    CancellationToken cancellationToken = default)
  {
    ObjectDisposedException.ThrowIf(disposed, this);
    ArgumentNullException.ThrowIfNull(request);
    return backend.ExecuteContextCommandAsync(request, cancellationToken);
  }

  public ValueTask<FsusWebViewCommandResult> OpenDeveloperToolsAsync(
    CancellationToken cancellationToken = default)
  {
    ObjectDisposedException.ThrowIf(disposed, this);
    cancellationToken.ThrowIfCancellationRequested();
    if (!Capabilities.DeveloperTools)
    {
      return ValueTask.FromResult(FsusWebViewCommandResult.Unsupported(
        "Developer tools are unavailable in this production or unsupported backend."));
    }

    return backend.OpenDeveloperToolsAsync(cancellationToken);
  }

  public async ValueTask<FsusWebViewPdfExportResult> ExportPdfAsync(
    FsusWebViewPdfExportOptions options,
    Stream destination,
    CancellationToken cancellationToken = default)
  {
    ObjectDisposedException.ThrowIf(disposed, this);
    ArgumentNullException.ThrowIfNull(options);
    ArgumentNullException.ThrowIfNull(destination);
    if (!destination.CanWrite)
    {
      throw new ArgumentException("The PDF destination stream must be writable.", nameof(destination));
    }

    if (options.GenerateTaggedPdf && !Capabilities.TaggedPdf)
    {
      return UnsupportedPdf("Tagged PDF generation is unavailable in this backend.");
    }

    if (options.GenerateDocumentOutline && !Capabilities.DocumentOutline)
    {
      return UnsupportedPdf("Document outline generation is unavailable in this backend.");
    }

    cancellationToken.ThrowIfCancellationRequested();
    var start = destination.CanSeek ? destination.Position : (long?)null;
    var startLength = destination.CanSeek ? destination.Length : (long?)null;
    using var proof = new PdfProofStream(destination);
    var result = await backend.ExportPdfAsync(options, proof, cancellationToken);
    cancellationToken.ThrowIfCancellationRequested();
    var destinationLeftOpen = IsStreamWritable(destination);
    var bytesWritten = BytesWritten(destination, start, proof.BytesWritten);
    var invalidDetail = InvalidPdfResultDetail(
      options,
      result,
      destination,
      start,
      startLength,
      proof,
      bytesWritten);
    if (!destinationLeftOpen || invalidDetail is not null)
    {
      return result with
      {
        Status = FsusWebViewCommandStatus.InvalidBackendResult,
        DestinationLeftOpen = destinationLeftOpen,
        BytesWritten = bytesWritten,
        Detail = destinationLeftOpen
          ? invalidDetail
          : "The caller-owned PDF destination stream is no longer writable.",
      };
    }

    return result with
    {
      DestinationLeftOpen = true,
      BytesWritten = bytesWritten,
    };
  }

  public void Dispose()
  {
    if (disposed)
    {
      return;
    }

    disposed = true;
    backend.ContextMenuRequested -= OnBackendContextMenuRequested;
    if (currentMenu is not null)
    {
      currentMenu.ItemActivated -= OnMenuItemActivated;
      currentMenu = null;
    }
  }

  private void AddSpellingEntries(
    FsusContextMenu menu,
    FsusWebViewContextMenuRequest request,
    FsusWebViewContextMenuLabels labels)
  {
    if (
      !Capabilities.SpellingSuggestions ||
      string.IsNullOrWhiteSpace(request.MisspelledWord) ||
      request.SpellingSuggestions.Count == 0)
    {
      return;
    }

    foreach (var suggestion in request.SpellingSuggestions)
    {
      if (string.IsNullOrWhiteSpace(suggestion.Replacement))
      {
        continue;
      }

      AddAction(
        menu,
        $"replace:{menuCommands.Count}",
        string.IsNullOrWhiteSpace(suggestion.AccessibleName)
          ? suggestion.Replacement
          : suggestion.AccessibleName,
        new FsusWebViewContextCommandRequest
        {
          Command = FsusWebViewContextCommand.ReplaceWord,
          Replacement = suggestion.Replacement,
          ViewportPoint = request.ViewportPoint,
        },
        Capabilities.ReplaceWord);
    }

    if (Capabilities.AddToDictionary)
    {
      AddAction(
        menu,
        "add-to-dictionary",
        labels.AddToDictionary,
        new FsusWebViewContextCommandRequest
        {
          Command = FsusWebViewContextCommand.AddToDictionary,
          Replacement = request.MisspelledWord,
          ViewportPoint = request.ViewportPoint,
        },
        true);
    }

    if (menu.Items.Count > 0)
    {
      menu.Items.Add(new FsusContextMenuSeparator());
    }
  }

  private void AddEditingEntries(
    FsusContextMenu menu,
    FsusWebViewContextMenuRequest request,
    FsusWebViewContextMenuLabels labels)
  {
    var capabilities = request.EditCapabilities;
    AddEditAction(menu, "cut", labels.Cut, FsusWebViewContextCommand.Cut,
      capabilities.HasFlag(FsusWebViewEditCapabilities.Cut));
    AddEditAction(menu, "copy", labels.Copy, FsusWebViewContextCommand.Copy,
      capabilities.HasFlag(FsusWebViewEditCapabilities.Copy));
    AddEditAction(menu, "paste", labels.Paste, FsusWebViewContextCommand.Paste,
      capabilities.HasFlag(FsusWebViewEditCapabilities.Paste));
    AddEditAction(menu, "rich-copy", labels.RichCopy, FsusWebViewContextCommand.RichCopy,
      capabilities.HasFlag(FsusWebViewEditCapabilities.RichCopy));
    AddEditAction(menu, "copy-html", labels.CopyHtml, FsusWebViewContextCommand.CopyHtml,
      capabilities.HasFlag(FsusWebViewEditCapabilities.HtmlCopy));
    AddEditAction(menu, "paste-plain", labels.PastePlainText,
      FsusWebViewContextCommand.PastePlainText,
      capabilities.HasFlag(FsusWebViewEditCapabilities.PlainTextPaste));
    AddEditAction(menu, "insert-paragraph", labels.InsertParagraph,
      FsusWebViewContextCommand.InsertParagraph,
      capabilities.HasFlag(FsusWebViewEditCapabilities.InsertParagraph));
  }

  private void AddEditAction(
    FsusContextMenu menu,
    string key,
    string header,
    FsusWebViewContextCommand command,
    bool isEnabled) =>
    AddAction(menu, key, header, new FsusWebViewContextCommandRequest
    {
      Command = command,
      ViewportPoint = currentViewportPoint,
    }, isEnabled);

  private void AddNativeFallback(
    FsusContextMenu menu,
    FsusWebViewContextMenuRequest request,
    FsusWebViewContextMenuLabels labels)
  {
    var hasValidSuggestion = false;
    for (var i = 0; i < request.SpellingSuggestions.Count; i += 1)
    {
      if (!string.IsNullOrWhiteSpace(request.SpellingSuggestions[i].Replacement))
      {
        hasValidSuggestion = true;
        break;
      }
    }
    var suggestionDataUnavailable =
      !Capabilities.SpellingSuggestions ||
      string.IsNullOrWhiteSpace(request.MisspelledWord) ||
      !hasValidSuggestion;
    if (
      !suggestionDataUnavailable ||
      !request.NativeMenuFallbackAvailable ||
      !Capabilities.NativeContextMenu)
    {
      return;
    }

    menu.Items.Add(new FsusContextMenuSeparator());
    AddAction(menu, "native-menu", labels.UseNativeMenu, new FsusWebViewContextCommandRequest
    {
      Command = FsusWebViewContextCommand.UseNativeMenu,
      ViewportPoint = request.ViewportPoint,
    }, true);
  }

  private void AddAction(
    FsusContextMenu menu,
    string key,
    string header,
    FsusWebViewContextCommandRequest command,
    bool isEnabled)
  {
    var actionKey = $"{ActionPrefix}{key}";
    menuCommands[actionKey] = command;
    menu.Items.Add(new FsusContextMenuItem
    {
      Key = actionKey,
      Header = header,
      IsEnabled = isEnabled,
    });
  }

  private static void NormalizeSeparators(FsusContextMenu menu)
  {
    while (menu.Items.Count > 0 && menu.Items[0] is FsusContextMenuSeparator)
    {
      menu.Items.RemoveAt(0);
    }

    while (menu.Items.Count > 0 && menu.Items[^1] is FsusContextMenuSeparator)
    {
      menu.Items.RemoveAt(menu.Items.Count - 1);
    }

    for (var index = menu.Items.Count - 1; index > 0; index--)
    {
      if (
        menu.Items[index] is FsusContextMenuSeparator &&
        menu.Items[index - 1] is FsusContextMenuSeparator)
      {
        menu.Items.RemoveAt(index);
      }
    }
  }

  private async void OnMenuItemActivated(
    object? sender,
    FsusContextMenuItemActivatedEventArgs args)
  {
    if (!menuCommands.TryGetValue(args.ActionKey, out var command))
    {
      return;
    }

    FsusWebViewCommandResult result;
    try
    {
      result = await ExecuteContextCommandAsync(command);
    }
    catch (Exception exception)
    {
      result = new FsusWebViewCommandResult(
        FsusWebViewCommandStatus.Rejected,
        exception.Message);
    }

    ContextCommandCompleted?.Invoke(this, result);
  }

  private void OnBackendContextMenuRequested(
    object? sender,
    FsusWebViewContextMenuRequestedEventArgs args) =>
    ContextMenuRequested?.Invoke(this, args);

  private static FsusWebViewPdfExportResult UnsupportedPdf(string detail) => new()
  {
    Status = FsusWebViewCommandStatus.Unsupported,
    DestinationLeftOpen = true,
    Detail = detail,
  };

  private static string? InvalidPdfResultDetail(
    FsusWebViewPdfExportOptions options,
    FsusWebViewPdfExportResult result,
    Stream destination,
    long? start,
    long? startLength,
    PdfProofStream proof,
    long bytesWritten)
  {
    if (result.Status != FsusWebViewCommandStatus.Succeeded)
    {
      return null;
    }

    if (proof.DisposeAttempted)
    {
      return "The backend attempted to close the caller-owned PDF destination stream.";
    }

    if (
      result.BytesWritten <= 0 ||
      proof.BytesWritten <= 0 ||
      bytesWritten <= 0 ||
      result.BytesWritten != proof.BytesWritten)
    {
      return "The backend did not prove a non-empty PDF write.";
    }

    if (
      !start.HasValue ||
      !startLength.HasValue ||
      !destination.CanSeek ||
      !destination.CanRead ||
      destination.Length <= startLength.Value)
    {
      return "The destination did not expose readable, seekable PDF growth for verification.";
    }

    if (options.GenerateTaggedPdf && !result.TaggedPdfApplied)
    {
      return "The backend did not prove the requested tagged-PDF result.";
    }

    if (
      options.GenerateDocumentOutline &&
      (!result.DocumentOutlineApplied ||
        result.Outline.Count == 0 ||
        !AreValidOutlineNodes(result.Outline)))
    {
      return "The backend did not prove the requested clickable outline result.";
    }

    if (bytesWritten > int.MaxValue)
    {
      return "The destination does not contain a complete PDF structure.";
    }

    var byteCount = (int)bytesWritten;
    if (destination is MemoryStream memoryStream &&
      memoryStream.TryGetBuffer(out var segment) &&
      start.Value >= 0 &&
      start.Value + byteCount <= segment.Count)
    {
      return VerifyPdfContent(
        segment.AsSpan((int)start.Value, byteCount),
        options,
        result);
    }

    var savedPosition = destination.Position;
    var rented = ArrayPool<byte>.Shared.Rent(byteCount);
    try
    {
      destination.Position = start.Value;
      var offset = 0;
      while (offset < byteCount)
      {
        var read = destination.Read(rented, offset, byteCount - offset);
        if (read == 0)
        {
          return "The destination does not contain a complete PDF structure.";
        }
        offset += read;
      }

      return VerifyPdfContent(rented.AsSpan(0, byteCount), options, result);
    }
    finally
    {
      destination.Position = savedPosition;
      ArrayPool<byte>.Shared.Return(rented);
    }
  }

  private static string? VerifyPdfContent(
    ReadOnlySpan<byte> content,
    FsusWebViewPdfExportOptions options,
    FsusWebViewPdfExportResult result)
  {
    if (!HasStructurallyValidPdf(content, out var catalog))
    {
      return "The destination does not contain a complete PDF structure.";
    }

    if (
      options.GenerateTaggedPdf &&
      catalog.IndexOf("/StructTreeRoot"u8) < 0 &&
      content.IndexOf("/StructTreeRoot"u8) < 0)
    {
      return "The PDF structure does not contain the requested tag tree.";
    }

    if (options.GenerateDocumentOutline)
    {
      if (catalog.IndexOf("/Outlines"u8) < 0 && content.IndexOf("/Outlines"u8) < 0)
      {
        return "The PDF structure does not contain the requested outline tree.";
      }

      var missingDestination = FindMissingOutlineDestination(content, result.Outline);
      if (missingDestination is not null)
      {
        return $"The PDF structure is missing outline destination '{missingDestination}'.";
      }
    }

    return null;
  }

  private static bool AreValidOutlineNodes(IReadOnlyList<FsusWebViewDocumentOutlineNode> nodes)
  {
    for (var i = 0; i < nodes.Count; i += 1)
    {
      if (!IsValidOutlineNode(nodes[i]))
      {
        return false;
      }
    }
    return true;
  }

  private static bool IsValidOutlineNode(FsusWebViewDocumentOutlineNode node)
  {
    if (string.IsNullOrWhiteSpace(node.Title) ||
      node.HeadingLevel is < 1 or > 6 ||
      string.IsNullOrWhiteSpace(node.Destination))
    {
      return false;
    }
    var children = node.Children;
    for (var i = 0; i < children.Count; i += 1)
    {
      var child = children[i];
      if (child.HeadingLevel <= node.HeadingLevel || !IsValidOutlineNode(child))
      {
        return false;
      }
    }
    return true;
  }

  private static string? FindMissingOutlineDestination(
    ReadOnlySpan<byte> content,
    IReadOnlyList<FsusWebViewDocumentOutlineNode> roots)
  {
    var nodes = new List<FsusWebViewDocumentOutlineNode>(roots.Count);
    var hasParenInDest = false;
    CollectOutlineNodes(roots, nodes, ref hasParenInDest);

    if (nodes.Count <= 2 || hasParenInDest)
    {
      for (var i = 0; i < nodes.Count; i += 1)
      {
        var dest = nodes[i].Destination;
        if (!ContainsPdfDestination(content, dest))
        {
          return dest;
        }
      }
      return null;
    }

    var foundDestinations = new HashSet<string>(StringComparer.Ordinal);
    var pos = 0;
    while (pos < content.Length)
    {
      var rel = content[pos..].IndexOf("/Dest ("u8);
      if (rel < 0)
      {
        break;
      }
      var destStart = pos + rel + 7;
      var closeRel = content[destStart..].IndexOf((byte)')');
      if (closeRel < 0)
      {
        break;
      }
      foundDestinations.Add(Encoding.ASCII.GetString(content.Slice(destStart, closeRel)));
      pos = destStart + closeRel + 1;
    }

    for (var i = 0; i < nodes.Count; i += 1)
    {
      var dest = nodes[i].Destination;
      if (!foundDestinations.Contains(dest))
      {
        return dest;
      }
    }
    return null;
  }

  private static void CollectOutlineNodes(
    IReadOnlyList<FsusWebViewDocumentOutlineNode> source,
    List<FsusWebViewDocumentOutlineNode> target,
    ref bool hasParenInDest)
  {
    for (var i = 0; i < source.Count; i += 1)
    {
      var node = source[i];
      target.Add(node);
      if (!hasParenInDest && node.Destination.Contains(')'))
      {
        hasParenInDest = true;
      }
      if (node.Children.Count > 0)
      {
        CollectOutlineNodes(node.Children, target, ref hasParenInDest);
      }
    }
  }

  private static bool ContainsPdfDestination(ReadOnlySpan<byte> content, string dest)
  {
    Span<byte> destBytes = dest.Length <= 256 ? stackalloc byte[dest.Length] : new byte[dest.Length];
    Encoding.ASCII.GetBytes(dest, destBytes);
    var pos = 0;
    while (pos < content.Length)
    {
      var rel = content[pos..].IndexOf("/Dest ("u8);
      if (rel < 0)
      {
        return false;
      }
      var destStart = pos + rel + 7;
      if (destStart + destBytes.Length < content.Length &&
        content.Slice(destStart, destBytes.Length).SequenceEqual(destBytes) &&
        content[destStart + destBytes.Length] == (byte)')')
      {
        return true;
      }
      pos = destStart;
    }
    return false;
  }

  private static bool HasStructurallyValidPdf(
    ReadOnlySpan<byte> span,
    out ReadOnlySpan<byte> catalog)
  {
    catalog = default;
    if (!span.StartsWith("%PDF-"u8))
    {
      return false;
    }

    if (!TryParseStartXrefOffset(span, out var xrefOffset) ||
      xrefOffset < 0 ||
      xrefOffset >= span.Length)
    {
      return false;
    }

    var xrefTarget = span[xrefOffset..];
    ReadOnlySpan<byte> rootObjectNumber;
    if (xrefTarget.StartsWith("xref"u8))
    {
      if (!TryExtractTrailerDictionary(xrefTarget, out var trailerDictionary) ||
        !TryReferencedObjectNumber(trailerDictionary, "Root"u8, out rootObjectNumber))
      {
        return false;
      }
    }
    else
    {
      if (!TryExtractXrefStreamDictionary(xrefTarget, out var xrefDictionary) ||
        !TryReferencedObjectNumber(xrefDictionary, "Root"u8, out rootObjectNumber))
      {
        return false;
      }
    }

    if (!TryReadObject(span, rootObjectNumber, 0, out catalog, out var catalogEnd) ||
      !HasPdfType(catalog, "Catalog"u8))
    {
      return false;
    }

    if (!TryReferencedObjectNumber(catalog, "Pages"u8, out var pagesObjectNumber) ||
      !TryReadObject(span, pagesObjectNumber, catalogEnd, out var pages, out var pagesEnd) ||
      !HasPdfType(pages, "Pages"u8))
    {
      return false;
    }

    if (!TryExtractFirstKidsPageReference(pages, out var pageObjectNumber))
    {
      return false;
    }

    return TryReadObject(span, pageObjectNumber, pagesEnd, out var page, out _) &&
      HasPdfType(page, "Page"u8);
  }

  private static bool TryParseStartXrefOffset(ReadOnlySpan<byte> content, out int xrefOffset)
  {
    xrefOffset = 0;
    var i = content.Length;
    while (i > 0 && IsPdfWhiteSpace(content[i - 1]))
    {
      i -= 1;
    }
    if (i < 5 || !content.Slice(i - 5, 5).SequenceEqual("%%EOF"u8))
    {
      return false;
    }
    i -= 5;

    var wsBeforeEof = 0;
    while (i > 0 && IsPdfWhiteSpace(content[i - 1]))
    {
      i -= 1;
      wsBeforeEof += 1;
    }
    if (wsBeforeEof == 0)
    {
      return false;
    }

    var digitsEnd = i;
    while (i > 0 && IsAsciiDigit(content[i - 1]))
    {
      i -= 1;
    }
    if (i == digitsEnd)
    {
      return false;
    }
    var digits = content.Slice(i, digitsEnd - i);

    var wsBeforeDigits = 0;
    while (i > 0 && IsPdfWhiteSpace(content[i - 1]))
    {
      i -= 1;
      wsBeforeDigits += 1;
    }
    if (wsBeforeDigits == 0 || i < 9 || !content.Slice(i - 9, 9).SequenceEqual("startxref"u8))
    {
      return false;
    }

    return Utf8Parser.TryParse(digits, out xrefOffset, out var consumed) &&
      consumed == digits.Length;
  }

  private static bool TryExtractTrailerDictionary(
    ReadOnlySpan<byte> xrefTarget,
    out ReadOnlySpan<byte> dictionary)
  {
    dictionary = default;
    var pos = 0;
    while (pos < xrefTarget.Length)
    {
      var rel = xrefTarget[pos..].IndexOf("trailer"u8);
      if (rel < 0)
      {
        return false;
      }
      var i = pos + rel + 7;
      while (i < xrefTarget.Length && IsPdfWhiteSpace(xrefTarget[i]))
      {
        i += 1;
      }
      if (i + 1 < xrefTarget.Length && xrefTarget[i] == (byte)'<' && xrefTarget[i + 1] == (byte)'<')
      {
        var dictStart = i + 2;
        var closeRel = xrefTarget[dictStart..].IndexOf(">>"u8);
        if (closeRel >= 0)
        {
          dictionary = xrefTarget.Slice(dictStart, closeRel);
          return true;
        }
        return false;
      }
      pos = pos + rel + 7;
    }
    return false;
  }

  private static bool TryExtractXrefStreamDictionary(
    ReadOnlySpan<byte> xrefTarget,
    out ReadOnlySpan<byte> dictionary)
  {
    dictionary = default;
    var i = 0;
    while (i < xrefTarget.Length && IsPdfWhiteSpace(xrefTarget[i]))
    {
      i += 1;
    }
    var digitStart = i;
    while (i < xrefTarget.Length && IsAsciiDigit(xrefTarget[i]))
    {
      i += 1;
    }
    if (i == digitStart)
    {
      return false;
    }
    if (!ConsumeRequiredWhitespace(xrefTarget, ref i) ||
      i >= xrefTarget.Length || xrefTarget[i] != (byte)'0')
    {
      return false;
    }
    i += 1;
    if (!ConsumeRequiredWhitespace(xrefTarget, ref i) ||
      i + 3 > xrefTarget.Length || !xrefTarget.Slice(i, 3).SequenceEqual("obj"u8))
    {
      return false;
    }
    i += 3;
    while (i < xrefTarget.Length && IsPdfWhiteSpace(xrefTarget[i]))
    {
      i += 1;
    }
    if (i + 2 > xrefTarget.Length || xrefTarget[i] != (byte)'<' || xrefTarget[i + 1] != (byte)'<')
    {
      return false;
    }
    var dictStart = i + 2;
    var rest = xrefTarget[dictStart..];
    var typePos = 0;
    while (typePos < rest.Length)
    {
      var rel = rest[typePos..].IndexOf("/Type"u8);
      if (rel < 0)
      {
        return false;
      }
      var afterType = typePos + rel + 5;
      while (afterType < rest.Length && IsPdfWhiteSpace(rest[afterType]))
      {
        afterType += 1;
      }
      if (afterType + 5 <= rest.Length && rest.Slice(afterType, 5).SequenceEqual("/XRef"u8))
      {
        var closeRel = rest[(afterType + 5)..].IndexOf(">>"u8);
        if (closeRel < 0)
        {
          return false;
        }
        dictionary = rest.Slice(0, typePos + rel);
        return true;
      }
      typePos = typePos + rel + 5;
    }
    return false;
  }

  private static bool TryReferencedObjectNumber(
    ReadOnlySpan<byte> dictionary,
    ReadOnlySpan<byte> key,
    out ReadOnlySpan<byte> number)
  {
    number = default;
    var pos = 0;
    while (pos < dictionary.Length)
    {
      var rel = dictionary[pos..].IndexOf((byte)'/');
      if (rel < 0)
      {
        return false;
      }
      var start = pos + rel + 1;
      if (start + key.Length <= dictionary.Length &&
        dictionary.Slice(start, key.Length).SequenceEqual(key))
      {
        var i = start + key.Length;
        if (ConsumeRequiredWhitespace(dictionary, ref i))
        {
          var numStart = i;
          while (i < dictionary.Length && IsAsciiDigit(dictionary[i]))
          {
            i += 1;
          }
          if (i > numStart)
          {
            var candidate = dictionary.Slice(numStart, i - numStart);
            if (ConsumeRequiredWhitespace(dictionary, ref i) &&
              i < dictionary.Length && dictionary[i] == (byte)'0')
            {
              i += 1;
              if (ConsumeRequiredWhitespace(dictionary, ref i) &&
                i < dictionary.Length && dictionary[i] == (byte)'R')
              {
                number = candidate;
                return true;
              }
            }
          }
        }
      }
      pos = start;
    }
    return false;
  }

  private static bool TryReadObject(
    ReadOnlySpan<byte> content,
    ReadOnlySpan<byte> objectNumber,
    int searchHint,
    out ReadOnlySpan<byte> body,
    out int endPosition)
  {
    body = default;
    endPosition = 0;
    var hasHint = searchHint > 0 && searchHint < content.Length;
    for (var pass = 0; pass < (hasHint ? 2 : 1); pass += 1)
    {
      var pos = hasHint && pass == 0 ? searchHint : 0;
      var limit = hasHint && pass == 1 ? searchHint : content.Length;
      while (pos < limit)
      {
        var rel = content.Slice(pos, limit - pos).IndexOf("obj"u8);
        if (rel < 0)
        {
          break;
        }
        var idx = pos + rel;
        var objEnd = idx + 3;
        if ((objEnd == content.Length || !IsWordByte(content[objEnd])) &&
          MatchesObjectHeaderBeforeObj(content, idx, objectNumber))
        {
          var endSearch = objEnd;
          while (endSearch < content.Length)
          {
            var endRel = content[endSearch..].IndexOf("endobj"u8);
            if (endRel < 0)
            {
              return false;
            }
            var endIdx = endSearch + endRel;
            var afterEnd = endIdx + 6;
            if ((endIdx == 0 || !IsWordByte(content[endIdx - 1])) &&
              (afterEnd == content.Length || !IsWordByte(content[afterEnd])))
            {
              body = content.Slice(objEnd, endIdx - objEnd);
              endPosition = afterEnd;
              return true;
            }
            endSearch = endIdx + 6;
          }
          return false;
        }
        pos = objEnd;
      }
    }
    return false;
  }

  private static bool MatchesObjectHeaderBeforeObj(
    ReadOnlySpan<byte> content,
    int objIndex,
    ReadOnlySpan<byte> objectNumber)
  {
    var i = objIndex;
    var wsAfterZero = 0;
    while (i > 0 && IsPdfWhiteSpace(content[i - 1]))
    {
      i -= 1;
      wsAfterZero += 1;
    }
    if (wsAfterZero == 0 || i == 0 || content[i - 1] != (byte)'0')
    {
      return false;
    }
    i -= 1;

    var wsBeforeZero = 0;
    while (i > 0 && IsPdfWhiteSpace(content[i - 1]))
    {
      i -= 1;
      wsBeforeZero += 1;
    }
    if (wsBeforeZero == 0 || i < objectNumber.Length)
    {
      return false;
    }
    i -= objectNumber.Length;
    if (!content.Slice(i, objectNumber.Length).SequenceEqual(objectNumber))
    {
      return false;
    }
    while (i > 0 && content[i - 1] != (byte)'\n' && IsPdfWhiteSpace(content[i - 1]))
    {
      i -= 1;
    }
    return i == 0 || content[i - 1] == (byte)'\n';
  }

  private static bool HasPdfType(ReadOnlySpan<byte> body, ReadOnlySpan<byte> typeName)
  {
    var pos = 0;
    while (pos < body.Length)
    {
      var rel = body[pos..].IndexOf("/Type"u8);
      if (rel < 0)
      {
        return false;
      }
      var i = pos + rel + 5;
      while (i < body.Length && IsPdfWhiteSpace(body[i]))
      {
        i += 1;
      }
      if (i < body.Length && body[i] == (byte)'/')
      {
        i += 1;
        if (i + typeName.Length <= body.Length &&
          body.Slice(i, typeName.Length).SequenceEqual(typeName))
        {
          var after = i + typeName.Length;
          if (after == body.Length || !IsWordByte(body[after]))
          {
            return true;
          }
        }
      }
      pos = pos + rel + 5;
    }
    return false;
  }

  private static bool TryExtractFirstKidsPageReference(
    ReadOnlySpan<byte> pages,
    out ReadOnlySpan<byte> pageNumber)
  {
    pageNumber = default;
    var pos = 0;
    while (pos < pages.Length)
    {
      var rel = pages[pos..].IndexOf("/Kids"u8);
      if (rel < 0)
      {
        return false;
      }
      var i = pos + rel + 5;
      while (i < pages.Length && IsPdfWhiteSpace(pages[i]))
      {
        i += 1;
      }
      if (i < pages.Length && pages[i] == (byte)'[')
      {
        var kidsStart = i + 1;
        var closeRel = pages[kidsStart..].IndexOf((byte)']');
        if (closeRel <= 0)
        {
          return false;
        }
        var kids = pages.Slice(kidsStart, closeRel);
        return TryFindFirstIndirectReference(kids, out pageNumber);
      }
      pos = pos + rel + 5;
    }
    return false;
  }

  private static bool TryFindFirstIndirectReference(
    ReadOnlySpan<byte> span,
    out ReadOnlySpan<byte> number)
  {
    number = default;
    var i = 0;
    while (i < span.Length)
    {
      if (!IsAsciiDigit(span[i]))
      {
        i += 1;
        continue;
      }
      var numStart = i;
      while (i < span.Length && IsAsciiDigit(span[i]))
      {
        i += 1;
      }
      var candidate = span.Slice(numStart, i - numStart);
      var j = i;
      if (ConsumeRequiredWhitespace(span, ref j) &&
        j < span.Length && span[j] == (byte)'0')
      {
        j += 1;
        if (ConsumeRequiredWhitespace(span, ref j) &&
          j < span.Length && span[j] == (byte)'R')
        {
          number = candidate;
          return true;
        }
      }
    }
    return false;
  }

  private static bool ConsumeRequiredWhitespace(ReadOnlySpan<byte> span, ref int index)
  {
    var start = index;
    while (index < span.Length && IsPdfWhiteSpace(span[index]))
    {
      index += 1;
    }
    return index > start;
  }

  private static bool IsPdfWhiteSpace(byte b) =>
    b == (byte)' ' || (uint)(b - 0x09) <= 0x04u;

  private static bool IsAsciiDigit(byte b) => (uint)(b - (byte)'0') <= 9u;

  private static bool IsWordByte(byte b) =>
    (uint)(b - (byte)'0') <= 9u ||
    (uint)((b | 0x20) - (byte)'a') <= 25u ||
    b == (byte)'_';

  private static bool IsStreamWritable(Stream destination)
  {
    try
    {
      return destination.CanWrite;
    }
    catch (ObjectDisposedException)
    {
      return false;
    }
  }

  private static long BytesWritten(Stream destination, long? start, long reported)
  {
    try
    {
      return start.HasValue && destination.CanSeek
        ? Math.Max(0, destination.Position - start.Value)
        : Math.Max(0, reported);
    }
    catch (ObjectDisposedException)
    {
      return Math.Max(0, reported);
    }
  }

  private sealed class PdfProofStream(Stream destination) : Stream
  {
    public long BytesWritten { get; private set; }
    public bool DisposeAttempted { get; private set; }

    public override bool CanRead => destination.CanRead;
    public override bool CanSeek => destination.CanSeek;
    public override bool CanWrite => destination.CanWrite;
    public override long Length => destination.Length;
    public override long Position
    {
      get => destination.Position;
      set => destination.Position = value;
    }

    public override void Flush() => destination.Flush();
    public override Task FlushAsync(CancellationToken cancellationToken) =>
      destination.FlushAsync(cancellationToken);
    public override int Read(byte[] buffer, int offset, int count) =>
      destination.Read(buffer, offset, count);
    public override long Seek(long offset, SeekOrigin origin) =>
      destination.Seek(offset, origin);
    public override void SetLength(long value) => destination.SetLength(value);

    public override void Write(byte[] buffer, int offset, int count)
    {
      destination.Write(buffer, offset, count);
      BytesWritten += count;
    }

    public override void Write(ReadOnlySpan<byte> buffer)
    {
      destination.Write(buffer);
      BytesWritten += buffer.Length;
    }

    public override async ValueTask WriteAsync(
      ReadOnlyMemory<byte> buffer,
      CancellationToken cancellationToken = default)
    {
      await destination.WriteAsync(buffer, cancellationToken);
      BytesWritten += buffer.Length;
    }

    public override async Task WriteAsync(
      byte[] buffer,
      int offset,
      int count,
      CancellationToken cancellationToken)
    {
      await destination.WriteAsync(buffer.AsMemory(offset, count), cancellationToken);
      BytesWritten += count;
    }

    protected override void Dispose(bool disposing)
    {
      if (disposing)
      {
        DisposeAttempted = true;
      }
    }

    public override ValueTask DisposeAsync()
    {
      DisposeAttempted = true;
      return ValueTask.CompletedTask;
    }
  }
}
