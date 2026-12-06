using System.Runtime.CompilerServices;
using Avalonia.Animation.Easings;

namespace FsusUI.Avalonia.Themes;

public enum FsusResolvedMotionMode
{
  Enabled,
  Reduced,
  Disabled,
}

public enum FsusMotionPreset
{
  ControlFeedback,
  PanelEnter,
  OverlayTransition,
  ListItemAppearance,
  ActionRowSafe,
}

public enum FsusMotionPhase
{
  Enter,
  Leave,
}

public readonly record struct FsusMotionTransform(double X, double Y, double Scale)
{
  public static FsusMotionTransform Terminal { get; } = new(0d, 0d, 1d);

  public static FsusMotionTransform TranslateY(double value) => new(0d, value, 1d);
}

public sealed record FsusMotionVisualState(
  double Opacity,
  FsusMotionTransform Transform)
{
  public static FsusMotionVisualState Terminal { get; } =
    new(1d, FsusMotionTransform.Terminal);
}

public sealed record FsusMotionRequest(FsusMotionPreset Preset)
{
  public FsusMotionPhase Phase { get; init; } = FsusMotionPhase.Enter;
  public int Index { get; init; }
}

public sealed record FsusMotionPlan(
  FsusMotionPreset Preset,
  FsusMotionPhase Phase,
  FsusResolvedMotionMode EffectiveMode,
  TimeSpan Duration,
  TimeSpan Delay,
  IEasing Easing,
  string DurationToken,
  string EasingToken,
  FsusMotionVisualState From,
  FsusMotionVisualState To,
  FsusMotionVisualState TerminalState,
  bool IsAnimated,
  bool PreservesFocus);

public sealed class FsusMotionModeChangedEventArgs : EventArgs
{
  public FsusMotionModeChangedEventArgs(
    FsusMotionMode previousMode,
    FsusMotionMode currentMode,
    FsusResolvedMotionMode previousEffectiveMode,
    FsusResolvedMotionMode currentEffectiveMode)
  {
    PreviousMode = previousMode;
    CurrentMode = currentMode;
    PreviousEffectiveMode = previousEffectiveMode;
    CurrentEffectiveMode = currentEffectiveMode;
  }

  public FsusMotionMode PreviousMode { get; }
  public FsusMotionMode CurrentMode { get; }
  public FsusResolvedMotionMode PreviousEffectiveMode { get; }
  public FsusResolvedMotionMode CurrentEffectiveMode { get; }
}

public sealed class FsusMotionService
{
  private const int MaxStaggerIndex = 19;
  private const int PresetCount = 5;
  private const int ModeCount = 3;
  private const int PhaseCount = 2;

  private static readonly PresetContract ControlFeedbackContract = new(
    FsusTokens.MotionDurationControlFastTimeSpan,
    FsusTokens.MotionDurationControlFastName,
    FsusTokens.MotionEasingStandardEasing,
    FsusTokens.MotionEasingStandardName,
    new FsusMotionVisualState(0.96d, FsusMotionTransform.Terminal),
    FsusMotionVisualState.Terminal,
    true);

  private static readonly PresetContract PanelEnterContract = new(
    FsusTokens.MotionDurationPanelTimeSpan,
    FsusTokens.MotionDurationPanelName,
    FsusTokens.MotionEasingEmphasizedEasing,
    FsusTokens.MotionEasingEmphasizedName,
    new FsusMotionVisualState(
      0d,
      FsusMotionTransform.TranslateY(FsusTokens.MotionDistanceMediumDouble)),
    new FsusMotionVisualState(
      0d,
      FsusMotionTransform.TranslateY(FsusTokens.MotionDistanceMediumDouble)),
    true);

  private static readonly PresetContract OverlayTransitionContract = new(
    FsusTokens.MotionDurationPanelTimeSpan,
    FsusTokens.MotionDurationPanelName,
    FsusTokens.MotionEasingEmphasizedEasing,
    FsusTokens.MotionEasingEmphasizedName,
    new FsusMotionVisualState(
      0d,
      FsusMotionTransform.TranslateY(FsusTokens.MotionDistanceSmallDouble)),
    new FsusMotionVisualState(0d, FsusMotionTransform.Terminal),
    true);

  private static readonly PresetContract ListItemAppearanceContract = new(
    FsusTokens.MotionDurationControlTimeSpan,
    FsusTokens.MotionDurationControlName,
    FsusTokens.MotionEasingStandardEasing,
    FsusTokens.MotionEasingStandardName,
    new FsusMotionVisualState(
      0d,
      FsusMotionTransform.TranslateY(FsusTokens.MotionDistanceSmallDouble)),
    new FsusMotionVisualState(
      0d,
      FsusMotionTransform.TranslateY(FsusTokens.MotionDistanceSmallDouble)),
    true);

  private static readonly PresetContract ActionRowSafeContract = new(
    FsusTokens.MotionDurationControlFastTimeSpan,
    FsusTokens.MotionDurationControlFastName,
    FsusTokens.MotionEasingStandardEasing,
    FsusTokens.MotionEasingStandardName,
    new FsusMotionVisualState(0.98d, FsusMotionTransform.Terminal),
    new FsusMotionVisualState(0.98d, FsusMotionTransform.Terminal),
    true);

  private static readonly PresetContract[] PresetContracts =
  [
    ControlFeedbackContract,
    PanelEnterContract,
    OverlayTransitionContract,
    ListItemAppearanceContract,
    ActionRowSafeContract,
  ];

  // Cached immutable plans for zero-allocation resolution on standard presets/modes/phases.
  private static readonly FsusMotionPlan[] BasePlanCache = BuildBasePlanCache();
  private static readonly FsusMotionPlan[] StaggeredListPlans = BuildStaggeredListPlans();

  public FsusMotionService(
    FsusMotionMode mode = FsusMotionMode.System,
    bool systemPrefersReducedMotion = false)
  {
    RequestedMode = NormalizeMode(mode);
    SystemPrefersReducedMotion = systemPrefersReducedMotion;
  }

  public event EventHandler<FsusMotionModeChangedEventArgs>? MotionModeChanged;

  public FsusMotionMode RequestedMode { get; private set; }
  public bool SystemPrefersReducedMotion { get; private set; }
  public FsusResolvedMotionMode EffectiveMode => ResolveEffectiveMode();

  public void SetMode(
    FsusMotionMode mode,
    bool? systemPrefersReducedMotion = null)
  {
    var previousMode = RequestedMode;
    var previousEffectiveMode = EffectiveMode;

    RequestedMode = NormalizeMode(mode);
    if (systemPrefersReducedMotion.HasValue)
    {
      SystemPrefersReducedMotion = systemPrefersReducedMotion.Value;
    }

    var currentEffectiveMode = EffectiveMode;
    if (previousMode == RequestedMode && previousEffectiveMode == currentEffectiveMode)
    {
      return;
    }

    MotionModeChanged?.Invoke(
      this,
      new FsusMotionModeChangedEventArgs(
        previousMode,
        RequestedMode,
        previousEffectiveMode,
        currentEffectiveMode));
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  public FsusMotionPlan Resolve(FsusMotionPreset preset) =>
    ResolveCore(preset, FsusMotionPhase.Enter, 0);

  public FsusMotionPlan Resolve(FsusMotionRequest request)
  {
    ArgumentNullException.ThrowIfNull(request);
    return ResolveCore(request.Preset, request.Phase, request.Index);
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private FsusMotionPlan ResolveCore(FsusMotionPreset preset, FsusMotionPhase phase, int index)
  {
    var mode = ResolveEffectiveMode();
    var presetIndex = (uint)preset;
    var phaseIndex = (uint)phase;
    if (presetIndex < PresetCount && phaseIndex < PhaseCount)
    {
      if (preset == FsusMotionPreset.ListItemAppearance && mode == FsusResolvedMotionMode.Enabled)
      {
        var clamped = Math.Clamp(index, 0, MaxStaggerIndex);
        return StaggeredListPlans[((int)phaseIndex * (MaxStaggerIndex + 1)) + clamped];
      }
      return BasePlanCache[(((int)presetIndex * ModeCount) + (int)mode) * PhaseCount + (int)phaseIndex];
    }

    return BuildPlan(preset, phase, mode, index);
  }

  private static FsusMotionPlan[] BuildBasePlanCache()
  {
    var cache = new FsusMotionPlan[PresetCount * ModeCount * PhaseCount];
    for (var preset = 0; preset < PresetCount; preset += 1)
    {
      for (var mode = 0; mode < ModeCount; mode += 1)
      {
        for (var phase = 0; phase < PhaseCount; phase += 1)
        {
          cache[((preset * ModeCount) + mode) * PhaseCount + phase] = BuildPlan(
            (FsusMotionPreset)preset,
            (FsusMotionPhase)phase,
            (FsusResolvedMotionMode)mode,
            0);
        }
      }
    }
    return cache;
  }

  private static FsusMotionPlan[] BuildStaggeredListPlans()
  {
    var count = MaxStaggerIndex + 1;
    var cache = new FsusMotionPlan[PhaseCount * count];
    for (var phase = 0; phase < PhaseCount; phase += 1)
    {
      for (var index = 0; index < count; index += 1)
      {
        cache[(phase * count) + index] = BuildPlan(
          FsusMotionPreset.ListItemAppearance,
          (FsusMotionPhase)phase,
          FsusResolvedMotionMode.Enabled,
          index);
      }
    }
    return cache;
  }

  private static FsusMotionPlan BuildPlan(
    FsusMotionPreset preset,
    FsusMotionPhase phase,
    FsusResolvedMotionMode mode,
    int index)
  {
    var contract = GetPresetContract(preset);
    var terminal = FsusMotionVisualState.Terminal;
    var usePresetMotion = mode == FsusResolvedMotionMode.Enabled;
    var leaving = phase == FsusMotionPhase.Leave;
    var duration = mode switch
    {
      FsusResolvedMotionMode.Disabled => TimeSpan.Zero,
      FsusResolvedMotionMode.Reduced => TimeSpan.FromMilliseconds(1),
      _ => contract.Duration,
    };
    var delay = usePresetMotion && preset == FsusMotionPreset.ListItemAppearance
      ? FsusTokens.MotionStaggerDefaultTimeSpan * Math.Clamp(index, 0, MaxStaggerIndex)
      : TimeSpan.Zero;

    return new FsusMotionPlan(
      preset,
      phase,
      mode,
      duration,
      delay,
      contract.Easing,
      contract.DurationToken,
      contract.EasingToken,
      usePresetMotion && !leaving ? contract.From : terminal,
      usePresetMotion && leaving ? contract.LeaveTo : terminal,
      terminal,
      mode != FsusResolvedMotionMode.Disabled,
      contract.PreservesFocus);
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private FsusResolvedMotionMode ResolveEffectiveMode() =>
    RequestedMode switch
    {
      FsusMotionMode.Disabled => FsusResolvedMotionMode.Disabled,
      FsusMotionMode.Reduced => FsusResolvedMotionMode.Reduced,
      FsusMotionMode.System when SystemPrefersReducedMotion => FsusResolvedMotionMode.Reduced,
      _ => FsusResolvedMotionMode.Enabled,
    };

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static FsusMotionMode NormalizeMode(FsusMotionMode mode) =>
    Enum.IsDefined(mode) ? mode : FsusMotionMode.System;

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static PresetContract GetPresetContract(FsusMotionPreset preset)
  {
    var index = (uint)preset;
    return index < PresetCount ? PresetContracts[index] : ControlFeedbackContract;
  }

  private sealed record PresetContract(
    TimeSpan Duration,
    string DurationToken,
    IEasing Easing,
    string EasingToken,
    FsusMotionVisualState From,
    FsusMotionVisualState LeaveTo,
    bool PreservesFocus);
}
