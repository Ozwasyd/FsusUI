using Avalonia;
using Avalonia.Automation;
using Avalonia.Automation.Peers;
using Avalonia.Automation.Provider;
using Avalonia.Controls;
using Avalonia.Controls.Primitives;
using Avalonia.Input;
using Avalonia.Interactivity;
using Avalonia.Media;
using Avalonia.VisualTree;
using FsusUI.Avalonia.Overlay;

namespace FsusUI.Avalonia.Controls;

public enum FsusPanelMotionState
{
  Hidden,
  Entering,
  Open,
  Leaving,
}

public enum FsusModalCloseReason
{
  Programmatic,
  Keyboard,
  PointerOutside,
  Confirm,
  Cancel,
}

public enum FsusModalClosePolicy
{
  Any,
  ExplicitOnly,
  Blocked,
}

public enum FsusDrawerPlacement
{
  Left,
  Right,
  Top,
  Bottom,
}

public enum FsusMessageBoxResult
{
  None,
  Confirm,
  Cancel,
  Closed,
}

public sealed class FsusModalCloseRequest(
  FsusModalSurface surface,
  FsusModalCloseReason reason,
  CancellationToken cancellationToken)
{
  public FsusModalSurface Surface { get; } = surface;
  public FsusModalCloseReason Reason { get; } = reason;
  public CancellationToken CancellationToken { get; } = cancellationToken;
}

public sealed class FsusModalClosedEventArgs(FsusModalCloseReason reason) : EventArgs
{
  public FsusModalCloseReason Reason { get; } = reason;
}

public abstract class FsusModalSurface : ContentControl, IFsusOverlayLifecycle
{
  public static readonly StyledProperty<bool> IsModalProperty =
    AvaloniaProperty.Register<FsusModalSurface, bool>(nameof(IsModal), true);

  public static readonly StyledProperty<bool> IsLoadingProperty =
    AvaloniaProperty.Register<FsusModalSurface, bool>(nameof(IsLoading));

  public static readonly StyledProperty<bool> IsDangerousProperty =
    AvaloniaProperty.Register<FsusModalSurface, bool>(nameof(IsDangerous));

  public static readonly StyledProperty<bool> CloseOnEscapeProperty =
    AvaloniaProperty.Register<FsusModalSurface, bool>(nameof(CloseOnEscape), true);

  public static readonly StyledProperty<bool> CloseOnPointerOutsideProperty =
    AvaloniaProperty.Register<FsusModalSurface, bool>(
      nameof(CloseOnPointerOutside),
      true);

  public static readonly StyledProperty<FsusModalClosePolicy> ClosePolicyProperty =
    AvaloniaProperty.Register<FsusModalSurface, FsusModalClosePolicy>(
      nameof(ClosePolicy),
      FsusModalClosePolicy.Any);

  public static readonly StyledProperty<string?> TitleProperty =
    AvaloniaProperty.Register<FsusModalSurface, string?>(nameof(Title));

  public static readonly StyledProperty<object?> BodyContentProperty =
    AvaloniaProperty.Register<FsusModalSurface, object?>(nameof(BodyContent));

  public static readonly StyledProperty<object?> FooterContentProperty =
    AvaloniaProperty.Register<FsusModalSurface, object?>(nameof(FooterContent));

  public static readonly StyledProperty<object?> ConfirmContentProperty =
    AvaloniaProperty.Register<FsusModalSurface, object?>(nameof(ConfirmContent));

  public static readonly StyledProperty<object?> CancelContentProperty =
    AvaloniaProperty.Register<FsusModalSurface, object?>(nameof(CancelContent));

  private readonly List<Control> focusScope = [];
  private FsusOverlayHost? overlayHost;
  private WeakReference<FsusOverlayHost>? lifecycleHost;
  private FsusModalCloseReason? pendingCloseReason;

  protected FsusModalSurface(string baseClass)
  {
    FsusComponentClasses.SetBaseClasses(this, baseClass);
    MotionState = FsusPanelMotionState.Hidden;
    SyncState();
  }

  public event EventHandler<EventArgs>? Opened;
  public event EventHandler<FsusModalClosedEventArgs>? Closed;
  public event EventHandler<EventArgs>? Confirmed;
  public event EventHandler<EventArgs>? Canceled;

  public bool IsModal
  {
    get => GetValue(IsModalProperty);
    set => SetValue(IsModalProperty, value);
  }

  public bool IsLoading
  {
    get => GetValue(IsLoadingProperty);
    set => SetValue(IsLoadingProperty, value);
  }

  public bool IsDangerous
  {
    get => GetValue(IsDangerousProperty);
    set => SetValue(IsDangerousProperty, value);
  }

  public bool CloseOnEscape
  {
    get => GetValue(CloseOnEscapeProperty);
    set => SetValue(CloseOnEscapeProperty, value);
  }

  public bool CloseOnPointerOutside
  {
    get => GetValue(CloseOnPointerOutsideProperty);
    set => SetValue(CloseOnPointerOutsideProperty, value);
  }

  public FsusModalClosePolicy ClosePolicy
  {
    get => GetValue(ClosePolicyProperty);
    set => SetValue(ClosePolicyProperty, value);
  }

  public string? Title
  {
    get => GetValue(TitleProperty);
    set => SetValue(TitleProperty, value);
  }

  public object? BodyContent
  {
    get => GetValue(BodyContentProperty);
    set => SetValue(BodyContentProperty, value);
  }

  public object? FooterContent
  {
    get => GetValue(FooterContentProperty);
    set => SetValue(FooterContentProperty, value);
  }

  public object? ConfirmContent
  {
    get => GetValue(ConfirmContentProperty);
    set => SetValue(ConfirmContentProperty, value);
  }

  public object? CancelContent
  {
    get => GetValue(CancelContentProperty);
    set => SetValue(CancelContentProperty, value);
  }

  public Control? RestoreFocusTo { get; set; }

  public Func<FsusModalCloseRequest, ValueTask<bool>>? BeforeClose { get; set; }

  public IList<Control> FocusScope => focusScope;

  public FsusOverlayEntry? OverlayEntry { get; private set; }

  public bool IsOpen { get; private set; }

  public FsusPanelMotionState MotionState { get; private set; }

  public FsusOverlayEntry Open(
    FsusOverlayHost host,
    FsusOverlayOptions? options = null)
  {
    ArgumentNullException.ThrowIfNull(host);
    return host.Open(this, CreateOverlayOptions(options));
  }

  public virtual async ValueTask<bool> ConfirmAsync(
    CancellationToken cancellationToken = default)
  {
    var closed = await RequestCloseAsync(FsusModalCloseReason.Confirm, cancellationToken);
    if (closed)
    {
      Confirmed?.Invoke(this, EventArgs.Empty);
    }

    return closed;
  }

  public virtual async ValueTask<bool> CancelAsync(
    CancellationToken cancellationToken = default)
  {
    var closed = await RequestCloseAsync(FsusModalCloseReason.Cancel, cancellationToken);
    if (closed)
    {
      Canceled?.Invoke(this, EventArgs.Empty);
    }

    return closed;
  }

  public async ValueTask<bool> RequestCloseAsync(
    FsusModalCloseReason reason = FsusModalCloseReason.Programmatic,
    CancellationToken cancellationToken = default)
  {
    if (cancellationToken.IsCancellationRequested)
    {
      return false;
    }

    if (OverlayEntry is null || overlayHost is null)
    {
      if (!await CanCloseAsync(reason, cancellationToken))
      {
        return false;
      }

      MarkClosed(reason);
      return true;
    }

    pendingCloseReason = reason;
    try
    {
      return await overlayHost.CloseAsync(
        OverlayEntry,
        ToOverlayReason(reason),
        cancellationToken);
    }
    finally
    {
      pendingCloseReason = null;
    }
  }

  protected ValueTask<bool> HandleKeyAsync(Key key) =>
    key == Key.Escape && CloseOnEscape
      ? RequestCloseAsync(FsusModalCloseReason.Keyboard)
      : ValueTask.FromResult(false);

  internal FsusOverlayOptions CreateOverlayOptions(FsusOverlayOptions? options = null)
  {
    var resolvedOptions = options ?? new FsusOverlayOptions();
    var externalClosing = resolvedOptions.Closing;
    return resolvedOptions with
    {
      IsModal = IsModal,
      CloseOnEscape = AllowsPassiveClose() && CloseOnEscape,
      CloseOnPointerOutside = AllowsPassiveClose() && CloseOnPointerOutside,
      RestoreFocusTo = RestoreFocusTo ?? resolvedOptions.RestoreFocusTo,
      FocusScope = focusScope.Count > 0 ? focusScope.ToArray() : resolvedOptions.FocusScope,
      Closing = async (request) =>
      {
        var reason = pendingCloseReason ?? FromOverlayReason(request.Reason);
        if (!await CanCloseAsync(reason, request.CancellationToken))
        {
          return false;
        }

        return externalClosing is null || await externalClosing(request);
      },
    };
  }

  public virtual void OnOverlayOpened(FsusOverlayEntry entry)
  {
    OverlayEntry = entry;
    overlayHost = entry.Content.Parent as FsusOverlayHost;
    if (overlayHost is not null)
    {
      lifecycleHost = new WeakReference<FsusOverlayHost>(overlayHost);
    }
    IsOpen = true;
    MotionState = FsusPanelMotionState.Open;
    SyncState();
    Opened?.Invoke(this, EventArgs.Empty);
  }

  public virtual void OnOverlayClosed(FsusOverlayCloseReason reason)
  {
    MarkClosed(pendingCloseReason ?? FromOverlayReason(reason));
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (
      change.Property == IsModalProperty ||
      change.Property == IsLoadingProperty ||
      change.Property == IsDangerousProperty ||
      change.Property == CloseOnEscapeProperty ||
      change.Property == CloseOnPointerOutsideProperty ||
      change.Property == ClosePolicyProperty ||
      change.Property == TitleProperty ||
      change.Property == BodyContentProperty ||
      change.Property == FooterContentProperty ||
      change.Property == ConfirmContentProperty ||
      change.Property == CancelContentProperty ||
      change.Property == ContentProperty)
    {
      SyncState();
    }
  }

  protected virtual void SyncState()
  {
    FsusComponentClasses.Ensure(this, "fsus-modal", IsModal);
    FsusComponentClasses.Ensure(this, "fsus-loading", IsLoading);
    FsusComponentClasses.Ensure(this, "fsus-dangerous", IsDangerous);
    FsusComponentClasses.Ensure(this, "fsus-open", IsOpen);
    FsusComponentClasses.Ensure(this, "fsus-hidden", !IsOpen);
    FsusComponentClasses.Ensure(this, "fsus-entering", MotionState == FsusPanelMotionState.Entering);
    FsusComponentClasses.Ensure(this, "fsus-leaving", MotionState == FsusPanelMotionState.Leaving);
    FsusComponentClasses.Ensure(this, "fsus-has-title", !string.IsNullOrWhiteSpace(Title));
    FsusComponentClasses.Ensure(this, "fsus-has-footer", FooterContent is not null);
    FsusComponentClasses.Ensure(this, "fsus-has-confirm", ConfirmContent is not null);
    FsusComponentClasses.Ensure(this, "fsus-has-cancel", CancelContent is not null);
    AutomationProperties.SetName(this, FsusComponentClasses.ResolveName(Title, Content));
    AutomationProperties.SetHelpText(this, BodyContent?.ToString() ?? string.Empty);
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Window);
    AutomationProperties.SetClassNameOverride(this, "Dialog");
    AutomationProperties.SetItemStatus(this, ModalStatus());
  }

  protected void AddClass(string className) =>
    FsusComponentClasses.Ensure(this, className, true);

  protected override AutomationPeer OnCreateAutomationPeer() =>
    new FsusModalSurfaceAutomationPeer(this);

  private bool TryGetLifecycleHost(out FsusOverlayHost host)
  {
    if (overlayHost is not null)
    {
      host = overlayHost;
      return true;
    }

    if (
      lifecycleHost is not null &&
      lifecycleHost.TryGetTarget(out var retainedHost))
    {
      host = retainedHost;
      return true;
    }

    host = null!;
    return false;
  }

  private sealed class FsusModalSurfaceAutomationPeer(FsusModalSurface owner)
    : ControlAutomationPeer(owner), IExpandCollapseProvider
  {
    public ExpandCollapseState ExpandCollapseState => owner.IsOpen
      ? ExpandCollapseState.Expanded
      : ExpandCollapseState.Collapsed;

    public bool ShowsMenu => false;

    public void Expand()
    {
      if (owner.IsOpen)
      {
        return;
      }

      if (!owner.IsEnabled || !owner.TryGetLifecycleHost(out var host))
      {
        throw new InvalidOperationException(
          "The modal surface cannot reopen without an enabled lifecycle host.");
      }

      owner.Open(host);
    }

    public void Collapse()
    {
      if (!owner.IsOpen)
      {
        return;
      }

      _ = owner.RequestCloseAsync().AsTask().GetAwaiter().GetResult();
    }
  }

  private async ValueTask<bool> CanCloseAsync(
    FsusModalCloseReason reason,
    CancellationToken cancellationToken)
  {
    if (cancellationToken.IsCancellationRequested || ClosePolicy == FsusModalClosePolicy.Blocked)
    {
      return false;
    }

    if (
      ClosePolicy == FsusModalClosePolicy.ExplicitOnly &&
      reason is FsusModalCloseReason.Keyboard or FsusModalCloseReason.PointerOutside)
    {
      return false;
    }

    return BeforeClose is null ||
      await BeforeClose(new FsusModalCloseRequest(this, reason, cancellationToken));
  }

  private void MarkClosed(FsusModalCloseReason reason)
  {
    if (!IsOpen && OverlayEntry is null)
    {
      return;
    }

    IsOpen = false;
    MotionState = FsusPanelMotionState.Hidden;
    OverlayEntry = null;
    overlayHost = null;
    SyncState();
    Closed?.Invoke(this, new FsusModalClosedEventArgs(reason));
  }

  private bool AllowsPassiveClose() => ClosePolicy == FsusModalClosePolicy.Any;

  private static readonly string[] ModalStatusTable =
  [
    "closed",                         // 0: !modal, closed, !dangerous, !loading
    "modal closed",                   // 1:  modal, closed, !dangerous, !loading
    "open",                           // 2: !modal, open,   !dangerous, !loading
    "modal open",                     // 3:  modal, open,   !dangerous, !loading
    "closed dangerous",               // 4: !modal, closed,  dangerous, !loading
    "modal closed dangerous",         // 5:  modal, closed,  dangerous, !loading
    "open dangerous",                 // 6: !modal, open,    dangerous, !loading
    "modal open dangerous",           // 7:  modal, open,    dangerous, !loading
    "closed loading",                 // 8: !modal, closed, !dangerous,  loading
    "modal closed loading",           // 9:  modal, closed, !dangerous,  loading
    "open loading",                   // 10: !modal, open,  !dangerous,  loading
    "modal open loading",             // 11:  modal, open,  !dangerous,  loading
    "closed dangerous loading",       // 12: !modal, closed, dangerous,  loading
    "modal closed dangerous loading", // 13:  modal, closed, dangerous,  loading
    "open dangerous loading",         // 14: !modal, open,   dangerous,  loading
    "modal open dangerous loading",   // 15:  modal, open,   dangerous,  loading
  ];

  private string ModalStatus() =>
    ModalStatusTable[
      (IsModal ? 1 : 0) |
      (IsOpen ? 2 : 0) |
      (IsDangerous ? 4 : 0) |
      (IsLoading ? 8 : 0)];

  private static FsusOverlayCloseReason ToOverlayReason(FsusModalCloseReason reason) =>
    reason switch
    {
      FsusModalCloseReason.Keyboard => FsusOverlayCloseReason.Keyboard,
      FsusModalCloseReason.PointerOutside => FsusOverlayCloseReason.PointerOutside,
      _ => FsusOverlayCloseReason.Programmatic,
    };

  protected static FsusModalCloseReason FromOverlayReason(FsusOverlayCloseReason reason) =>
    reason switch
    {
      FsusOverlayCloseReason.Keyboard => FsusModalCloseReason.Keyboard,
      FsusOverlayCloseReason.PointerOutside => FsusModalCloseReason.PointerOutside,
      _ => FsusModalCloseReason.Programmatic,
    };
}
