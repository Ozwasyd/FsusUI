using System.Runtime.CompilerServices;
using Avalonia.Controls;

namespace FsusUI.Avalonia.Controls;

public enum FsusComponentVariant
{
  Default,
  Primary,
  Success,
  Warning,
  Danger,
  Text,
  Info,
}

public enum FsusComponentSize
{
  Sm,
  Md,
  Lg,
}

internal static class FsusComponentClasses
{
  private static readonly string[] VariantClasses =
  [
    "fsus-default",
    "fsus-primary",
    "fsus-success",
    "fsus-warning",
    "fsus-danger",
    "fsus-text",
    "fsus-info",
  ];

  private static readonly string[] VariantNames =
  [
    "default",
    "primary",
    "success",
    "warning",
    "danger",
    "text",
    "info",
  ];

  private static readonly string[] SizeClasses =
  [
    "fsus-size-sm",
    "fsus-size-md",
    "fsus-size-lg",
  ];

  private static readonly string[] IconPlacementClasses =
  [
    "fsus-icon-none",
    "fsus-icon-leading",
    "fsus-icon-trailing",
    "fsus-icon-only",
  ];

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  public static void SetBaseClasses(Control control, string baseClass)
  {
    Ensure(control, "fsus-control", true);
    Ensure(control, baseClass, true);
  }

  public static void SyncVariant(Control control, FsusComponentVariant variant)
  {
    SyncExclusiveClass(control, VariantClasses, (int)NormalizeVariant(variant));
  }

  public static void SyncSize(Control control, FsusComponentSize size)
  {
    SyncExclusiveClass(control, SizeClasses, (int)size);
  }

  public static void SyncIconPlacement(
    Control control,
    FsusButtonIconPlacement placement)
  {
    SyncExclusiveClass(control, IconPlacementClasses, (int)placement);
  }

  private static void SyncExclusiveClass(Control control, string[] classSet, int activeIndex)
  {
    var classes = control.Classes;
    var target = classSet[activeIndex];
    var hasTarget = false;
    for (var j = classes.Count - 1; j >= 0; j -= 1)
    {
      var current = classes[j];
      if (ReferenceEquals(current, target) || string.Equals(current, target, StringComparison.Ordinal))
      {
        hasTarget = true;
        continue;
      }
      for (var i = 0; i < classSet.Length; i += 1)
      {
        if (i != activeIndex &&
          (ReferenceEquals(current, classSet[i]) || string.Equals(current, classSet[i], StringComparison.Ordinal)))
        {
          classes.RemoveAt(j);
          break;
        }
      }
    }
    if (!hasTarget)
    {
      classes.Add(target);
    }
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  public static void Ensure(Control control, string className, bool enabled)
  {
    var classes = control.Classes;
    var count = classes.Count;
    if (enabled)
    {
      for (var i = 0; i < count; i += 1)
      {
        var current = classes[i];
        if (ReferenceEquals(current, className) || string.Equals(current, className, StringComparison.Ordinal))
        {
          return;
        }
      }
      classes.Add(className);
    }
    else
    {
      for (var i = count - 1; i >= 0; i -= 1)
      {
        var current = classes[i];
        if (ReferenceEquals(current, className) || string.Equals(current, className, StringComparison.Ordinal))
        {
          classes.RemoveAt(i);
          return;
        }
      }
    }
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  public static string VariantName(FsusComponentVariant variant) =>
    VariantNames[(int)NormalizeVariant(variant)];

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  public static string ResolveName(string? title, object? fallback)
  {
    if (!string.IsNullOrWhiteSpace(title))
    {
      return title!;
    }

    return fallback switch
    {
      null => string.Empty,
      string text => text,
      _ => fallback.ToString() ?? string.Empty,
    };
  }

  [MethodImpl(MethodImplOptions.AggressiveInlining)]
  private static FsusComponentVariant NormalizeVariant(FsusComponentVariant variant) =>
    (uint)variant <= (uint)FsusComponentVariant.Info
      ? variant
      : FsusComponentVariant.Default;
}

internal static class FsusControlAvailability
{
  public static void SyncDisabled(Control control, bool isDisabled, ref bool? enabledBeforeDisabled)
  {
    if (isDisabled)
    {
      enabledBeforeDisabled ??= control.IsEnabled;
      control.IsEnabled = false;
    }
    else if (enabledBeforeDisabled.HasValue)
    {
      control.IsEnabled = enabledBeforeDisabled.Value;
      enabledBeforeDisabled = null;
    }
  }

  public static void SyncGroupChild<TControl>(
    TControl child,
    bool isGroupEnabled,
    Dictionary<TControl, bool> enabledBeforeGroupDisabled)
    where TControl : Control
  {
    if (!isGroupEnabled)
    {
      enabledBeforeGroupDisabled.TryAdd(child, child.IsEnabled);
      child.IsEnabled = false;
    }
    else if (enabledBeforeGroupDisabled.Remove(child, out var wasEnabled))
    {
      child.IsEnabled = wasEnabled;
    }
  }
}
