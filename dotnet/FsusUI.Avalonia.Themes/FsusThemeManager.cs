using Avalonia;
using Avalonia.Controls;
using Avalonia.Media;
using Avalonia.Styling;

namespace FsusUI.Avalonia.Themes;

public enum FsusThemeVariant
{
  Light,
  Dark,
}

public enum FsusDensity
{
  Compact,
  Default,
  Spacious,
}

public enum FsusMotionMode
{
  System,
  Enabled,
  Reduced,
  Disabled,
}

public sealed record FsusThemeOptions
{
  public static FsusThemeOptions Default { get; } = new();

  public FsusThemeVariant Variant { get; init; } = FsusThemeVariant.Light;
  public bool HighContrast { get; init; }
  public FsusDensity Density { get; init; } = FsusDensity.Default;
  public FsusMotionMode MotionMode { get; init; } = FsusMotionMode.System;
  public Color? AccentOverride { get; init; }
  public FsusThemePaletteOptions? Palette { get; init; }
  public bool FollowSystemTheme { get; init; }
  public FsusTypographyOptions Typography { get; init; } =
    FsusTypographyOptions.Default;
}

public sealed record FsusThemePaletteOptions
{
  public IBrush? Background { get; init; }
  public IBrush? Surface { get; init; }
  public IBrush? SurfaceRaised { get; init; }
  public IBrush? Text { get; init; }
  public IBrush? MutedText { get; init; }
  public IBrush? Border { get; init; }
  public IBrush? Icon { get; init; }
}

public sealed record FsusTypographyOptions
{
  public static FsusTypographyOptions Default { get; } = new();

  public IReadOnlyList<string> ApplicationFontFamilies { get; init; } = [];
  public IReadOnlyList<string> ApplicationMonospaceFontFamilies { get; init; } = [];
  public bool UseSystemFallback { get; init; } = true;
}

public static class FsusThemeResourceKeys
{
  public const string BackgroundBrush = "FsusThemeBackgroundBrush";
  public const string SurfaceBrush = "FsusThemeSurfaceBrush";
  public const string SurfaceRaisedBrush = "FsusThemeSurfaceRaisedBrush";
  public const string TextEditorSurfaceBrush = "FsusThemeTextEditorSurfaceBrush";
  public const string TextBrush = "FsusThemeTextBrush";
  public const string MutedTextBrush = "FsusThemeMutedTextBrush";
  public const string BorderBrush = "FsusThemeBorderBrush";
  public const string IconBrush = "FsusThemeIconBrush";
  public const string FocusBrush = "FsusThemeFocusBrush";
  public const string DangerBrush = "FsusThemeDangerBrush";
  public const string DisabledSurfaceBrush = "FsusThemeDisabledSurfaceBrush";
  public const string LoadingBrush = "FsusThemeLoadingBrush";
  public const string ValuePickerTrackBrush = "FsusThemeValuePickerTrackBrush";
  public const string DisabledOpacity = "FsusThemeDisabledOpacity";
  public const string FocusThickness = "FsusThemeFocusThickness";
  public const string DensityControlDefaultY = FsusTokens.DensityControlDefaultYResourceKey;
  public const string DensityControlCompactY = FsusTokens.DensityControlCompactYResourceKey;
  public const string MotionModeCurrent = "FsusMotionModeCurrent";
  public const string MotionDurationEffective = "FsusMotionDurationEffective";
  public const string MotionEasingEffective = "FsusMotionEasingEffective";
  public const string BodyFontStack = "FsusTypographyBodyFontStack";
  public const string MonospaceFontStack = "FsusTypographyMonospaceFontStack";
}

public sealed class FsusThemeManager
{
  private const string FocusBorderThicknessResourceKey = "FsusThemeFocusBorderThickness";
  private const string PickerSurfaceResourceKey = "FsusThemePickerSurfaceBrush";
  private const string TreeSurfaceResourceKey = "FsusThemeTreeSurfaceBrush";
  private static readonly string[] SpecializedSurfaceResourceKeys =
  [
    PickerSurfaceResourceKey,
    "FsusThemeDateTimeSurfaceBrush",
    "FsusThemeUploadSurfaceBrush",
    "FsusThemeDataDisplaySurfaceBrush",
    "FsusThemeMediaSurfaceBrush",
    "FsusThemeDataTableSurfaceBrush",
    "FsusThemeVirtualizationSurfaceBrush",
    TreeSurfaceResourceKey,
    "FsusThemeTextViewerSurfaceBrush",
    "FsusThemePublicShellSurfaceBrush",
    "FsusThemeProductPrimitiveSurfaceBrush",
    "FsusThemePerceptionChallengeSurfaceBrush",
  ];

  private static readonly ThemePalette LightPalette =
    ThemePalette.Parse(
      "#FFFFFF",
      "#FFFFFF",
      "#F8FAFC",
      "#FFFFFF",
      "#FFFFFF",
      "#EEF3FA",
      "#111827",
      "#6B7280",
      "#D9DEE8",
      "#2A599C",
      "#2A599C",
      "#D92D20",
      "#F1F5F9",
      "#E8EEF7",
      0.46d,
      2d);

  private static readonly ThemePalette DarkPalette =
    ThemePalette.Parse(
      "#121214",
      "#171F2C",
      "#1F2937",
      "#1B2433",
      "#1B2433",
      "#243043",
      "#F0F0F4",
      "#B6C0CF",
      "#394657",
      "#7EA6DA",
      "#4B79CC",
      "#F97066",
      "#202A38",
      "#243043",
      0.5d,
      2d);

  private static readonly ThemePalette HighContrastPalette =
    ThemePalette.Parse(
      "#000000",
      "#000000",
      "#111827",
      "#000000",
      "#000000",
      "#1F2937",
      "#FFFFFF",
      "#FDE68A",
      "#FFFFFF",
      "#FFFF00",
      "#FFFF00",
      "#FF6B6B",
      "#1F2937",
      "#1F2937",
      0.72d,
      3d);

  private static string? cachedBodyStack;
  private static FontFamily? cachedBodyFont;
  private static string? cachedMonospaceStack;
  private static FontFamily? cachedMonospaceFont;

  private static FontFamily ResolveFontFamily(
    string stack,
    ref string? lastStack,
    ref FontFamily? lastFont)
  {
    if (lastFont is not null && string.Equals(lastStack, stack, StringComparison.Ordinal))
    {
      return lastFont;
    }
    var parsed = FontFamily.Parse(stack);
    lastStack = stack;
    lastFont = parsed;
    return parsed;
  }

  public FsusThemeOptions CurrentOptions { get; private set; } =
    FsusThemeOptions.Default;

  public FsusThemeOptions Apply(Application application, FsusThemeOptions options)
  {
    ArgumentNullException.ThrowIfNull(application);

    var resolved = Apply(application.Resources, options);
    application.RequestedThemeVariant = resolved.FollowSystemTheme
      ? ThemeVariant.Default
      : resolved.Variant == FsusThemeVariant.Dark
        ? ThemeVariant.Dark
        : ThemeVariant.Light;

    return resolved;
  }

  public FsusThemeOptions Apply(IResourceDictionary resources, FsusThemeOptions options)
  {
    ArgumentNullException.ThrowIfNull(resources);
    ArgumentNullException.ThrowIfNull(options);

    var resolved = Normalize(options);
    var palette = resolved.HighContrast
      ? HighContrastPalette
      : resolved.Variant == FsusThemeVariant.Dark
        ? DarkPalette
        : LightPalette;

    ApplyPalette(resources, palette, resolved.HighContrast ? null : resolved.Palette);
    ApplyAccent(resources, resolved.AccentOverride);
    ApplyTypography(resources, resolved.Typography);
    ApplyDensity(resources, resolved.Density);
    ApplyMotion(resources, resolved.MotionMode);

    CurrentOptions = resolved;
    return resolved;
  }

  private static FsusThemeOptions Normalize(FsusThemeOptions options)
  {
    return options with
    {
      Variant = NormalizeEnum(options.Variant, FsusThemeVariant.Light),
      Density = NormalizeEnum(options.Density, FsusDensity.Default),
      MotionMode = NormalizeEnum(options.MotionMode, FsusMotionMode.System),
    };
  }

  private static TEnum NormalizeEnum<TEnum>(TEnum value, TEnum fallback)
    where TEnum : struct, Enum
  {
    return Enum.IsDefined(value) ? value : fallback;
  }

  private static void ApplyPalette(
    IResourceDictionary resources,
    ThemePalette palette,
    FsusThemePaletteOptions? overrides)
  {
    SetBrush(resources, FsusThemeResourceKeys.BackgroundBrush, overrides?.Background, palette.Background);
    SetBrush(resources, FsusThemeResourceKeys.SurfaceBrush, overrides?.Surface, palette.Surface);
    SetBrush(resources, FsusThemeResourceKeys.SurfaceRaisedBrush, overrides?.SurfaceRaised, palette.SurfaceRaised);
    if (overrides?.Surface is { } surfaceOverride)
    {
      foreach (var resourceKey in SpecializedSurfaceResourceKeys)
      {
        if (!resources.TryGetValue(resourceKey, out var existing) || !ReferenceEquals(existing, surfaceOverride))
        {
          resources[resourceKey] = surfaceOverride;
        }
      }
    }
    else
    {
      var treeColor = palette.TreeSurface;
      SolidColorBrush? sharedSurfaceBrush = null;
      if (resources.TryGetValue(TreeSurfaceResourceKey, out var existingTree) &&
        existingTree is SolidColorBrush existingSolid &&
        existingSolid.Color == treeColor)
      {
        sharedSurfaceBrush = existingSolid;
      }
      sharedSurfaceBrush ??= new SolidColorBrush(treeColor);
      foreach (var resourceKey in SpecializedSurfaceResourceKeys)
      {
        SetBrushReferenceIfChanged(resources, resourceKey, sharedSurfaceBrush, treeColor);
      }
    }
    SetBrush(
      resources,
      FsusThemeResourceKeys.TextEditorSurfaceBrush,
      overrides?.Surface,
      palette.TextEditorSurface);
    SetBrush(
      resources,
      FsusThemeResourceKeys.ValuePickerTrackBrush,
      overrides?.SurfaceRaised,
      palette.ValuePickerTrack);
    SetBrush(resources, FsusThemeResourceKeys.TextBrush, overrides?.Text, palette.Text);
    SetBrush(resources, FsusThemeResourceKeys.MutedTextBrush, overrides?.MutedText, palette.MutedText);
    SetBrush(resources, FsusThemeResourceKeys.BorderBrush, overrides?.Border, palette.Border);
    SetBrush(resources, FsusThemeResourceKeys.IconBrush, overrides?.Icon, palette.Text);
    SetBrush(resources, FsusThemeResourceKeys.FocusBrush, palette.Focus);
    SetBrush(
      resources,
      FsusTokens.ComponentStateButtonPrimaryBackgroundDefaultResourceKey,
      palette.Text);
    SetBrush(
      resources,
      FsusTokens.ComponentStateButtonPrimaryBackgroundHoverResourceKey,
      palette.PrimaryHover);
    SetBrush(
      resources,
      FsusTokens.ColorActionPrimaryBrushResourceKey,
      palette.PrimaryHover);
    SetBrush(resources, FsusThemeResourceKeys.DangerBrush, palette.Danger);
    SetBrush(
      resources,
      FsusThemeResourceKeys.DisabledSurfaceBrush,
      palette.DisabledSurface);
    SetBrush(resources, FsusThemeResourceKeys.LoadingBrush, palette.Loading);
    SetResourceIfChanged(resources, FsusThemeResourceKeys.DisabledOpacity, palette.DisabledOpacity);
    SetResourceIfChanged(resources, FsusThemeResourceKeys.FocusThickness, palette.FocusThickness);
    SetResourceIfChanged(resources, FocusBorderThicknessResourceKey, new Thickness(palette.FocusThickness));
  }

  private static void ApplyAccent(IResourceDictionary resources, Color? accent)
  {
    if (accent is null)
    {
      return;
    }

    var color = accent.Value;
    SolidColorBrush? brush = null;
    if (resources.TryGetValue(FsusThemeResourceKeys.FocusBrush, out var existingFocus) &&
      existingFocus is SolidColorBrush existingSolid &&
      existingSolid.Color == color)
    {
      brush = existingSolid;
    }
    brush ??= new SolidColorBrush(color);

    SetBrushReferenceIfChanged(resources, FsusThemeResourceKeys.FocusBrush, brush, color);
    SetBrushReferenceIfChanged(resources, FsusTokens.ColorActionPrimaryBrushResourceKey, brush, color);
    SetBrushReferenceIfChanged(resources, FsusTokens.ColorFocusRingBrushResourceKey, brush, color);
    SetBrushReferenceIfChanged(resources, FsusTokens.ComponentStateButtonPrimaryBackgroundHoverResourceKey, brush, color);
  }

  private static void ApplyDensity(IResourceDictionary resources, FsusDensity density)
  {
    var values = density switch
    {
      FsusDensity.Compact => (DefaultY: 40d, CompactY: 36d),
      FsusDensity.Spacious => (DefaultY: 48d, CompactY: 44d),
      _ => (DefaultY: 44d, CompactY: 40d),
    };

    SetResourceIfChanged(resources, FsusThemeResourceKeys.DensityControlDefaultY, values.DefaultY);
    SetResourceIfChanged(resources, FsusThemeResourceKeys.DensityControlCompactY, values.CompactY);
  }

  private static void ApplyTypography(
    IResourceDictionary resources,
    FsusTypographyOptions options
  )
  {
    var bodyStack = BuildFontStack(
      options.ApplicationFontFamilies,
      FsusTokens.TypographyFamilyBodyValue,
      options.UseSystemFallback
    );
    var monospaceStack = BuildFontStack(
      options.ApplicationMonospaceFontFamilies,
      FsusTokens.TypographyFamilyMonospaceValue,
      options.UseSystemFallback
    );

    SetResourceIfChanged(resources, FsusThemeResourceKeys.BodyFontStack, bodyStack);
    SetResourceIfChanged(resources, FsusThemeResourceKeys.MonospaceFontStack, monospaceStack);
    SetResourceIfChanged(
      resources,
      FsusTokens.TypographyFamilyBodyResourceKey,
      ResolveFontFamily(bodyStack, ref cachedBodyStack, ref cachedBodyFont));
    SetResourceIfChanged(
      resources,
      FsusTokens.TypographyFamilyMonospaceResourceKey,
      ResolveFontFamily(monospaceStack, ref cachedMonospaceStack, ref cachedMonospaceFont));
  }

  private static string BuildFontStack(
    IReadOnlyList<string> applicationFonts,
    string stableStack,
    bool useSystemFallback
  )
  {
    if (applicationFonts.Count == 0)
    {
      return stableStack;
    }
    var families = new List<string>(applicationFonts.Count + 1);
    for (var i = 0; i < applicationFonts.Count; i += 1)
    {
      var family = applicationFonts[i];
      if (!string.IsNullOrWhiteSpace(family))
      {
        families.Add(family.Trim());
      }
    }
    if (families.Count == 0)
    {
      return stableStack;
    }
    if (useSystemFallback)
    {
      families.Add(stableStack);
    }

    return string.Join(", ", families);
  }

  private static void ApplyMotion(IResourceDictionary resources, FsusMotionMode motionMode)
  {
    SetResourceIfChanged(
      resources,
      FsusThemeResourceKeys.MotionModeCurrent,
      motionMode switch
      {
        FsusMotionMode.Enabled => "enabled",
        FsusMotionMode.Reduced => "reduced",
        FsusMotionMode.Disabled => "disabled",
        _ => "system",
      });
    SetResourceIfChanged(
      resources,
      FsusThemeResourceKeys.MotionDurationEffective,
      motionMode is FsusMotionMode.Reduced or FsusMotionMode.Disabled
        ? TimeSpan.FromMilliseconds(1)
        : FsusTokens.MotionDurationControlTimeSpan);
    SetResourceIfChanged(
      resources,
      FsusThemeResourceKeys.MotionEasingEffective,
      FsusTokens.MotionEasingStandardEasing);
  }

  private static void SetResourceIfChanged(IResourceDictionary resources, string key, double value)
  {
    if (resources.TryGetValue(key, out var existing) && existing is double d && d == value)
    {
      return;
    }
    resources[key] = value;
  }

  private static void SetResourceIfChanged(IResourceDictionary resources, string key, string value)
  {
    if (resources.TryGetValue(key, out var existing) && existing is string s && string.Equals(s, value, StringComparison.Ordinal))
    {
      return;
    }
    resources[key] = value;
  }

  private static void SetResourceIfChanged<T>(IResourceDictionary resources, string key, T value)
  {
    if (resources.TryGetValue(key, out var existing) &&
      existing is T typed &&
      EqualityComparer<T>.Default.Equals(typed, value))
    {
      return;
    }
    resources[key] = value;
  }

  private static void SetBrushReferenceIfChanged(
    IResourceDictionary resources,
    string key,
    SolidColorBrush brush,
    Color color)
  {
    if (resources.TryGetValue(key, out var existing) &&
      existing is SolidColorBrush sb &&
      sb.Color == color)
    {
      return;
    }
    resources[key] = brush;
  }

  private static void SetBrush(IResourceDictionary resources, string key, Color color)
  {
    if (resources.TryGetValue(key, out var existing) &&
      existing is SolidColorBrush sb &&
      sb.Color == color)
    {
      return;
    }
    resources[key] = new SolidColorBrush(color);
  }

  private static void SetBrush(
    IResourceDictionary resources,
    string key,
    IBrush? brush,
    Color fallback)
  {
    if (brush is not null)
    {
      if (!resources.TryGetValue(key, out var existing) || !ReferenceEquals(existing, brush))
      {
        resources[key] = brush;
      }
      return;
    }
    SetBrush(resources, key, fallback);
  }

  private sealed record ThemePalette(
    Color Background,
    Color Surface,
    Color SurfaceRaised,
    Color TreeSurface,
    Color TextEditorSurface,
    Color ValuePickerTrack,
    Color Text,
    Color MutedText,
    Color Border,
    Color Focus,
    Color PrimaryHover,
    Color Danger,
    Color DisabledSurface,
    Color Loading,
    double DisabledOpacity,
    double FocusThickness)
  {
    public static ThemePalette Parse(
      string background,
      string surface,
      string surfaceRaised,
      string treeSurface,
      string textEditorSurface,
      string valuePickerTrack,
      string text,
      string mutedText,
      string border,
      string focus,
      string primaryHover,
      string danger,
      string disabledSurface,
      string loading,
      double disabledOpacity,
      double focusThickness) =>
      new(
        Color.Parse(background),
        Color.Parse(surface),
        Color.Parse(surfaceRaised),
        Color.Parse(treeSurface),
        Color.Parse(textEditorSurface),
        Color.Parse(valuePickerTrack),
        Color.Parse(text),
        Color.Parse(mutedText),
        Color.Parse(border),
        Color.Parse(focus),
        Color.Parse(primaryHover),
        Color.Parse(danger),
        Color.Parse(disabledSurface),
        Color.Parse(loading),
        disabledOpacity,
        focusThickness);
  }
}
