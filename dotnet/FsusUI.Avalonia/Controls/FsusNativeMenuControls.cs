using Avalonia;
using Avalonia.Automation;
using Avalonia.Controls;
using Avalonia.Input;
using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Windows.Input;

namespace FsusUI.Avalonia.Controls;

public enum FsusNativeMenuProfile
{
  StandardDocumentWindow = 0,
  PreserveRoots = 1,
}

[Flags]
public enum FsusNativeMenuSynthesizedRoots
{
  None = 0,
  Application = 1 << 0,
  File = 1 << 1,
  Window = 1 << 2,
  Help = 1 << 3,
  All = Application | File | Window | Help,
}

public sealed record FsusNativeMenuOptions
{
  public static FsusNativeMenuOptions Default { get; } = new();

  public FsusNativeMenuProfile Profile { get; init; } =
    FsusNativeMenuProfile.StandardDocumentWindow;

  public FsusNativeMenuSynthesizedRoots SynthesizedRoots { get; init; } =
    FsusNativeMenuSynthesizedRoots.All;
}

public sealed class FsusNativeMenuBuilder : IDisposable
{
  private readonly List<MenuCommandBinding> commandBindings = [];
  private readonly IFsusMacOSNativeMenuAdapter macOSAdapter;

  public FsusNativeMenuBuilder()
    : this(FsusMacOSNativeMenuAdapter.Instance)
  {
  }

  internal FsusNativeMenuBuilder(IFsusMacOSNativeMenuAdapter macOSAdapter)
  {
    this.macOSAdapter = macOSAdapter ??
      throw new ArgumentNullException(nameof(macOSAdapter));
  }

  public int ActiveSubscriptionCount => commandBindings.Count;

  public NativeMenu Build(
    IEnumerable<FsusNativeMenuItemModel> rootModels,
    FsusShortcutPlatform platform = FsusShortcutPlatform.Auto)
  {
    return Build(rootModels, FsusNativeMenuOptions.Default, platform);
  }

  public NativeMenu Build(
    IEnumerable<FsusNativeMenuItemModel> rootModels,
    FsusNativeMenuOptions options,
    FsusShortcutPlatform platform = FsusShortcutPlatform.Auto)
  {
    ArgumentNullException.ThrowIfNull(options);
    Dispose();
    var resolvedPlatform = ResolvePlatform(platform);
    var resolvedOptions = NormalizeOptions(options);
    var menu = new NativeMenu();

    var adaptedModels = AdaptForPlatform(rootModels, resolvedOptions, resolvedPlatform);
    foreach (var model in adaptedModels)
    {
      var nativeItem = BuildItem(model, resolvedPlatform);
      if (nativeItem is not null)
      {
        menu.Items.Add(nativeItem);
      }
    }

    if (resolvedPlatform == FsusShortcutPlatform.macOS)
    {
      BindMacOSServicesMenu(menu);
    }

    return menu;
  }

  public void AttachTo(
    TopLevel topLevel,
    IEnumerable<FsusNativeMenuItemModel> rootModels,
    FsusShortcutPlatform platform = FsusShortcutPlatform.Auto)
  {
    AttachTo(topLevel, rootModels, FsusNativeMenuOptions.Default, platform);
  }

  public void AttachTo(
    TopLevel topLevel,
    IEnumerable<FsusNativeMenuItemModel> rootModels,
    FsusNativeMenuOptions options,
    FsusShortcutPlatform platform = FsusShortcutPlatform.Auto)
  {
    ArgumentNullException.ThrowIfNull(topLevel);
    var menu = Build(rootModels, options, platform);
    NativeMenu.SetMenu(topLevel, menu);
  }

  public void AttachTo(
    Application app,
    IEnumerable<FsusNativeMenuItemModel> rootModels,
    FsusShortcutPlatform platform = FsusShortcutPlatform.Auto)
  {
    AttachTo(app, rootModels, FsusNativeMenuOptions.Default, platform);
  }

  public void AttachTo(
    Application app,
    IEnumerable<FsusNativeMenuItemModel> rootModels,
    FsusNativeMenuOptions options,
    FsusShortcutPlatform platform = FsusShortcutPlatform.Auto)
  {
    ArgumentNullException.ThrowIfNull(app);
    var menu = Build(rootModels, options, platform);
    NativeMenu.SetMenu(app, menu);
  }

  public void Dispose()
  {
    for (var i = 0; i < commandBindings.Count; i += 1)
    {
      commandBindings[i].Detach();
    }
    commandBindings.Clear();
  }

  private NativeMenuItemBase? BuildItem(
    FsusNativeMenuItemModel model,
    FsusShortcutPlatform platform)
  {
    if (model.IsSeparator)
    {
      return new NativeMenuItemSeparator();
    }

    if (model.IsRecentGroup)
    {
      return BuildRecentSubmenu(model, platform);
    }

    if (model.Items.Count > 0)
    {
      var subMenu = new NativeMenu();
      foreach (var child in model.Items)
      {
        var nativeChild = BuildItem(child, platform);
        if (nativeChild is not null)
        {
          subMenu.Items.Add(nativeChild);
        }
      }

      var submenuItem = new NativeMenuItem
      {
        Header = model.Header,
        ToolTip = model.AccessibleDescription,
        Menu = subMenu,
      };
      FsusNativeMenuMetadata.Set(
        submenuItem,
        model.Role,
        model.Command?.Id ?? NullIfEmpty(model.Id),
        model.AccessibleName ?? model.Header ?? string.Empty);
      return submenuItem;
    }

    var cmd = model.Command;
    var item = new NativeMenuItem
    {
      Header = model.Header ?? cmd?.Label,
    };
    var tooltip = model.AccessibleDescription ?? cmd?.Description;
    if (tooltip is not null)
    {
      item.ToolTip = tooltip;
    }
    if (cmd is not null)
    {
      if (!cmd.IsEnabled)
      {
        item.IsEnabled = false;
      }
      if (cmd.IsChecked)
      {
        item.IsChecked = true;
      }
      if (cmd.ToggleType != FsusMenuItemToggleType.None)
      {
        item.ToggleType = (MenuItemToggleType)(int)cmd.ToggleType;
      }
      var gesture = cmd.Gesture?.ToNativeMenuKeyGesture(platform);
      if (gesture is not null)
      {
        item.Gesture = gesture;
      }
    }

    if (cmd is not null)
    {
      var role = cmd.Role != FsusPlatformRole.None
        ? cmd.Role
        : model.Role;
      var binding = new MenuCommandBinding(this, item, cmd, role, platform, model.AccessibleName);
      item.Command = binding;
      FsusNativeMenuMetadata.Set(
        item,
        role,
        cmd.Id,
        model.AccessibleName ?? cmd.Label);
      binding.Attach();
      commandBindings.Add(binding);
    }
    else
    {
      if (platform == FsusShortcutPlatform.macOS &&
          IsMacOSNativeResponderRole(model.Role))
      {
        item.Command = new RoleResponderCommand(macOSAdapter, model.Role);
      }
      FsusNativeMenuMetadata.Set(
        item,
        model.Role,
        NullIfEmpty(model.Id),
        model.AccessibleName ?? model.Header ?? string.Empty);
    }

    return item;
  }

  private void ExecuteRoleOrCommand(
    FsusPlatformRole role,
    FsusShortcutPlatform platform,
    FsusPlatformCommand command)
  {
    if (platform != FsusShortcutPlatform.macOS ||
        !IsMacOSNativeResponderRole(role) ||
        !macOSAdapter.TryExecuteRole(role))
    {
      command.Execute();
    }
  }

  private void BindMacOSServicesMenu(NativeMenu menu)
  {
    var servicesMenu = FindServicesSubmenu(menu);
    if (servicesMenu is not null)
    {
      macOSAdapter.BindServicesMenu(servicesMenu);
    }
  }

  private static NativeMenu? FindServicesSubmenu(NativeMenu menu)
  {
    for (var i = 0; i < menu.Items.Count; i += 1)
    {
      if (menu.Items[i] is not NativeMenuItem item)
      {
        continue;
      }
      if (FsusNativeMenuMetadata.GetRole(item) == FsusPlatformRole.Services &&
          item.Menu is not null)
      {
        return item.Menu;
      }
      if (item.Menu is not null)
      {
        var nested = FindServicesSubmenu(item.Menu);
        if (nested is not null)
        {
          return nested;
        }
      }
    }
    return null;
  }

  private static bool IsMacOSNativeResponderRole(FsusPlatformRole role) =>
    role is FsusPlatformRole.Hide or
      FsusPlatformRole.HideOthers or
      FsusPlatformRole.ShowAll or
      FsusPlatformRole.Quit or
      FsusPlatformRole.WindowMinimize or
      FsusPlatformRole.WindowZoom or
      FsusPlatformRole.WindowBringAllToFront;

  private NativeMenuItem BuildRecentSubmenu(
    FsusNativeMenuItemModel model,
    FsusShortcutPlatform platform)
  {
    var subMenu = new NativeMenu();

    if (model.RecentItems.Count == 0)
    {
      subMenu.Items.Add(new NativeMenuItem
      {
        Header = "No Recent Items",
        IsEnabled = false,
      });
    }
    else
    {
      foreach (var file in model.RecentItems)
      {
        var recentPath = file;
        var recentItem = new NativeMenuItem
        {
          Header = recentPath,
          ToolTip = $"Open recent item {recentPath}",
          Command = new ActionCommand(() => true, _ => model.OpenRecentAction?.Invoke(recentPath)),
        };
        FsusNativeMenuMetadata.Set(
          recentItem,
          FsusPlatformRole.FileOpenRecent,
          NullIfEmpty(model.Id),
          $"Open recent item {recentPath}");
        subMenu.Items.Add(recentItem);
      }

      if (model.ClearRecentAction is not null)
      {
        subMenu.Items.Add(new NativeMenuItemSeparator());
        var clearItem = new NativeMenuItem
        {
          Header = "Clear Recent",
          ToolTip = "Clear the recent items list",
          Command = new ActionCommand(() => true, _ => model.ClearRecentAction.Invoke()),
        };
        FsusNativeMenuMetadata.Set(
          clearItem,
          FsusPlatformRole.DockClearRecent,
          null,
          "Clear recent items");
        subMenu.Items.Add(clearItem);
      }
    }

    var recentGroup = new NativeMenuItem
    {
      Header = model.Header ?? "Open Recent",
      Menu = subMenu,
    };
    FsusNativeMenuMetadata.Set(
      recentGroup,
      model.Role,
      NullIfEmpty(model.Id),
      model.AccessibleName ?? model.Header ?? "Open Recent");
    return recentGroup;
  }

  private static string? NullIfEmpty(string value) =>
    string.IsNullOrWhiteSpace(value) ? null : value;

  private static FsusNativeMenuOptions NormalizeOptions(
    FsusNativeMenuOptions options)
  {
    return options with
    {
      Profile = Enum.IsDefined(typeof(FsusNativeMenuProfile), options.Profile)
        ? options.Profile
        : FsusNativeMenuProfile.StandardDocumentWindow,
      SynthesizedRoots =
        options.SynthesizedRoots & FsusNativeMenuSynthesizedRoots.All,
    };
  }

  private static List<FsusNativeMenuItemModel> AdaptForPlatform(
    IEnumerable<FsusNativeMenuItemModel> roots,
    FsusNativeMenuOptions options,
    FsusShortcutPlatform platform)
  {
    if (options.Profile == FsusNativeMenuProfile.PreserveRoots)
    {
      return CloneRoots(roots);
    }

    if (platform == FsusShortcutPlatform.macOS)
    {
      return AdaptForMac(roots, options.SynthesizedRoots);
    }

    return AdaptForWindowsLinux(roots, options.SynthesizedRoots);
  }

  private static List<FsusNativeMenuItemModel> CloneRoots(IEnumerable<FsusNativeMenuItemModel> roots)
  {
    var list = roots is ICollection<FsusNativeMenuItemModel> coll
      ? new List<FsusNativeMenuItemModel>(coll.Count)
      : new List<FsusNativeMenuItemModel>();
    foreach (var root in roots)
    {
      list.Add(CloneModel(root));
    }
    return list;
  }

  private static List<FsusNativeMenuItemModel> AdaptForMac(
    IEnumerable<FsusNativeMenuItemModel> roots,
    FsusNativeMenuSynthesizedRoots synthesized)
  {
    var list = CloneRoots(roots);
    FsusNativeMenuItemModel? appMenu = null;
    for (var i = 0; i < list.Count; i += 1)
    {
      if (IsApplicationMenu(list[i]))
      {
        appMenu = list[i];
        break;
      }
    }
    if (appMenu is not null)
    {
      appMenu.Header ??= "Application";
      appMenu.AccessibleName ??= "Application menu";
      appMenu.Role = FsusPlatformRole.Application;
    }
    else if (synthesized.HasFlag(FsusNativeMenuSynthesizedRoots.Application))
    {
      appMenu = new FsusNativeMenuItemModel
      {
        Header = "Application",
        AccessibleName = "Application menu",
        Role = FsusPlatformRole.Application,
      };
      list.Insert(0, appMenu);
    }

    if (appMenu is not null)
    {
      var existingItems = new List<FsusNativeMenuItemModel>(appMenu.Items.Count + 4);
      for (var i = 0; i < appMenu.Items.Count; i += 1)
      {
        existingItems.Add(appMenu.Items[i]);
      }
      for (var i = 0; i < list.Count;)
      {
        var item = list[i];
        if (!ReferenceEquals(item, appMenu) && IsMacApplicationRole(item.Role))
        {
          existingItems.Add(item);
          list.RemoveAt(i);
        }
        else
        {
          i += 1;
        }
      }
      var customItems = new List<FsusNativeMenuItemModel>();
      for (var i = 0; i < existingItems.Count; i += 1)
      {
        var item = existingItems[i];
        if (!item.IsSeparator && item.Role is FsusPlatformRole.None or FsusPlatformRole.Application)
        {
          customItems.Add(item);
        }
      }
      appMenu.Items.Clear();

      AppendSeparated(
        appMenu.Items,
        ResolveRoleItem(
          existingItems,
          FsusPlatformRole.About,
          "app.about",
          "About Application"));
      AppendSeparated(
        appMenu.Items,
        ResolveRoleItem(
          existingItems,
          FsusPlatformRole.Preferences,
          "app.preferences",
          "Preferences...",
          new FsusShortcutGesture(Key.OemComma, KeyModifiers.Control)));
      AppendSeparated(appMenu.Items, customItems);
      AppendSeparated(
        appMenu.Items,
        ResolveRoleItem(
          existingItems,
          FsusPlatformRole.Services,
          "app.services",
          "Services",
          createCommand: false));
      AppendSeparated(
        appMenu.Items,
        [
          ResolveRoleItem(
            existingItems,
            FsusPlatformRole.Hide,
            "app.hide",
            "Hide Application",
            new FsusShortcutGesture(Key.H, KeyModifiers.Control)),
          ResolveRoleItem(
            existingItems,
            FsusPlatformRole.HideOthers,
            "app.hideOthers",
            "Hide Others",
            new FsusShortcutGesture(
              Key.H,
              KeyModifiers.Control | KeyModifiers.Alt)),
          ResolveRoleItem(
            existingItems,
            FsusPlatformRole.ShowAll,
            "app.showAll",
            "Show All",
            createCommand: false),
        ]);
      AppendSeparated(
        appMenu.Items,
        ResolveRoleItem(
          existingItems,
          FsusPlatformRole.Quit,
          "app.quit",
          "Quit Application",
          new FsusShortcutGesture(Key.Q, KeyModifiers.Control)));
    }

    NormalizeMacWindowMenu(list, synthesized);
    return SortTopLevelMenus(list, includeApplication: true);
  }

  private static List<FsusNativeMenuItemModel> AdaptForWindowsLinux(
    IEnumerable<FsusNativeMenuItemModel> roots,
    FsusNativeMenuSynthesizedRoots synthesized)
  {
    var fileMenuAvailable = synthesized.HasFlag(FsusNativeMenuSynthesizedRoots.File);
    var helpMenuAvailable = synthesized.HasFlag(FsusNativeMenuSynthesizedRoots.Help);
    if (!fileMenuAvailable || !helpMenuAvailable)
    {
      foreach (var root in roots)
      {
        if (!fileMenuAvailable && IsFileMenu(root))
        {
          fileMenuAvailable = true;
        }
        if (!helpMenuAvailable && IsHelpMenu(root))
        {
          helpMenuAvailable = true;
        }
        if (fileMenuAvailable && helpMenuAvailable)
        {
          break;
        }
      }
    }

    if (!fileMenuAvailable || !helpMenuAvailable)
    {
      return AdaptConstrainedForWindowsLinux(roots);
    }

    var result = roots is ICollection<FsusNativeMenuItemModel> rootColl
      ? new List<FsusNativeMenuItemModel>(rootColl.Count + 2)
      : new List<FsusNativeMenuItemModel>();
    FsusNativeMenuItemModel? aboutItem = null;
    FsusNativeMenuItemModel? preferencesItem = null;
    FsusNativeMenuItemModel? quitItem = null;
    FsusNativeMenuItemModel? fileMenu = null;
    FsusNativeMenuItemModel? helpMenu = null;

    foreach (var root in roots)
    {
      if (IsApplicationMenu(root))
      {
        ExtractRoles(root, ref aboutItem, ref preferencesItem, ref quitItem);
        continue;
      }

      var filtered = FilterMenu(root, ref aboutItem, ref preferencesItem, ref quitItem, isRoot: true);
      if (filtered is not null)
      {
        result.Add(filtered);
        if (fileMenu is null && IsFileMenu(filtered))
        {
          fileMenu = filtered;
        }
        if (helpMenu is null && IsHelpMenu(filtered))
        {
          helpMenu = filtered;
        }
      }
    }

    if (fileMenu is null)
    {
      fileMenu = new FsusNativeMenuItemModel
      {
        Header = "File",
        AccessibleName = "File menu",
        Role = FsusPlatformRole.File,
      };
      result.Add(fileMenu);
    }
    else
    {
      fileMenu.Role = FsusPlatformRole.File;
      fileMenu.AccessibleName ??= "File menu";
    }

    if (preferencesItem is not null)
    {
      preferencesItem.Header = "Preferences";
      AppendSeparated(fileMenu.Items, preferencesItem);
    }

    var exitItem = quitItem ?? FsusNativeMenuItemModel.Action(
      new FsusPlatformCommand("app.exit", "Exit", FsusPlatformRole.Quit)
      {
        Gesture = new FsusShortcutGesture(Key.F4, KeyModifiers.Alt),
      });
    exitItem.Header = "Exit";
    AppendSeparated(fileMenu.Items, exitItem);

    if (helpMenu is null)
    {
      helpMenu = new FsusNativeMenuItemModel { Header = "Help", Role = FsusPlatformRole.Help };
      result.Add(helpMenu);
    }
    helpMenu.Role = FsusPlatformRole.Help;
    helpMenu.AccessibleName ??= "Help menu";

    AppendSeparated(helpMenu.Items, aboutItem ?? new FsusNativeMenuItemModel
    {
      Header = "About",
      AccessibleName = "About",
      Role = FsusPlatformRole.About,
    });

    NormalizeSeparators(fileMenu.Items);
    NormalizeSeparators(helpMenu.Items);
    return SortTopLevelMenus(result, includeApplication: false);
  }

  private static List<FsusNativeMenuItemModel>
    AdaptConstrainedForWindowsLinux(IEnumerable<FsusNativeMenuItemModel> roots)
  {
    var result = new List<FsusNativeMenuItemModel>();
    foreach (var root in roots)
    {
      FsusNativeMenuItemModel? unusedAbout = null;
      FsusNativeMenuItemModel? unusedPreferences = null;
      FsusNativeMenuItemModel? unusedQuit = null;
      var filtered = FilterMenu(
        root,
        ref unusedAbout,
        ref unusedPreferences,
        ref unusedQuit,
        relocateAbout: false,
        relocatePreferencesQuit: false,
        isRoot: true);
      if (filtered is not null)
      {
        result.Add(filtered);
      }
    }

    return SortTopLevelMenus(result, includeApplication: true);
  }

  private static void ExtractRoles(
    FsusNativeMenuItemModel menu,
    ref FsusNativeMenuItemModel? about,
    ref FsusNativeMenuItemModel? preferences,
    ref FsusNativeMenuItemModel? quit)
  {
    foreach (var child in menu.Items)
    {
      if (child.Role == FsusPlatformRole.About && about is null)
      {
        about = child;
      }
      else if (child.Role == FsusPlatformRole.Preferences && preferences is null)
      {
        preferences = child;
      }
      else if (child.Role == FsusPlatformRole.Quit && quit is null)
      {
        quit = child;
      }

      if (child.Items.Count > 0)
      {
        ExtractRoles(child, ref about, ref preferences, ref quit);
      }
    }
  }

  private static FsusNativeMenuItemModel? FilterMenu(
    FsusNativeMenuItemModel source,
    ref FsusNativeMenuItemModel? about,
    ref FsusNativeMenuItemModel? preferences,
    ref FsusNativeMenuItemModel? quit,
    bool relocateAbout = true,
    bool relocatePreferencesQuit = true,
    bool isRoot = false)
  {
    if (source.Role is FsusPlatformRole.Services or
                       FsusPlatformRole.Hide or
                       FsusPlatformRole.HideOthers or
                       FsusPlatformRole.ShowAll or
                       FsusPlatformRole.WindowMinimize or
                       FsusPlatformRole.WindowZoom or
                       FsusPlatformRole.WindowClose or
                       FsusPlatformRole.WindowBringAllToFront)
    {
      return null;
    }

    if (relocateAbout && source.Role == FsusPlatformRole.About)
    {
      about ??= CloneModel(source);
      return null;
    }

    if (relocatePreferencesQuit && source.Role == FsusPlatformRole.Preferences)
    {
      preferences ??= CloneModel(source);
      return null;
    }

    if (relocatePreferencesQuit && source.Role == FsusPlatformRole.Quit)
    {
      quit ??= CloneModel(source);
      return null;
    }

    if (!isRoot && source.Items.Count == 0)
    {
      return source;
    }

    var copy = CopyWithoutChildren(source);
    var sourceItems = source.Items;
    for (var i = 0; i < sourceItems.Count; i += 1)
    {
      var filtered = FilterMenu(
        sourceItems[i],
        ref about,
        ref preferences,
        ref quit,
        relocateAbout,
        relocatePreferencesQuit,
        isRoot: false);
      if (filtered is not null)
      {
        copy.Items.Add(filtered);
      }
    }

    return copy;
  }

  private static void NormalizeMacWindowMenu(
    List<FsusNativeMenuItemModel> menus,
    FsusNativeMenuSynthesizedRoots synthesized)
  {
    FsusNativeMenuItemModel? windowMenu = null;
    for (var i = 0; i < menus.Count; i += 1)
    {
      if (IsWindowMenu(menus[i]))
      {
        windowMenu = menus[i];
        break;
      }
    }
    if (windowMenu is null)
    {
      if (!synthesized.HasFlag(FsusNativeMenuSynthesizedRoots.Window))
      {
        return;
      }

      windowMenu = new FsusNativeMenuItemModel
      {
        Header = "Window",
        AccessibleName = "Window menu",
        Role = FsusPlatformRole.Window,
      };
      menus.Add(windowMenu);
    }
    else
    {
      windowMenu.Header ??= "Window";
      windowMenu.AccessibleName ??= "Window menu";
      windowMenu.Role = FsusPlatformRole.Window;
    }

    var existingItems = new List<FsusNativeMenuItemModel>(windowMenu.Items.Count);
    var customItems = new List<FsusNativeMenuItemModel>();
    FsusNativeMenuItemModel? close = null;
    for (var i = 0; i < windowMenu.Items.Count; i += 1)
    {
      var item = windowMenu.Items[i];
      existingItems.Add(item);
      if (!item.IsSeparator && !IsMacWindowRole(item.Role))
      {
        customItems.Add(item);
      }
      if (close is null && item.Role == FsusPlatformRole.WindowClose)
      {
        close = item;
      }
    }
    windowMenu.Items.Clear();

    if (close is not null)
    {
      AppendSeparated(windowMenu.Items, close);
    }
    AppendSeparated(
      windowMenu.Items,
      [
        ResolveRoleItem(
          existingItems,
          FsusPlatformRole.WindowMinimize,
          "window.minimize",
          "Minimize",
          new FsusShortcutGesture(Key.M, KeyModifiers.Control)),
        ResolveRoleItem(
          existingItems,
          FsusPlatformRole.WindowZoom,
          "window.zoom",
          "Zoom",
          createCommand: false),
      ]);
    AppendSeparated(windowMenu.Items, customItems);
    AppendSeparated(
      windowMenu.Items,
      ResolveRoleItem(
        existingItems,
        FsusPlatformRole.WindowBringAllToFront,
        "window.bringAllToFront",
        "Bring All to Front",
        createCommand: false));
  }

  private static FsusNativeMenuItemModel ResolveRoleItem(
    IReadOnlyList<FsusNativeMenuItemModel> items,
    FsusPlatformRole role,
    string commandId,
    string label,
    FsusShortcutGesture? gesture = null,
    bool createCommand = true)
  {
    FsusNativeMenuItemModel? existing = null;
    for (var i = 0; i < items.Count; i += 1)
    {
      if (items[i].Role == role)
      {
        existing = items[i];
        break;
      }
    }
    if (existing is null && createCommand)
    {
      return FsusNativeMenuItemModel.Action(
        new FsusPlatformCommand(commandId, label, role) { Gesture = gesture });
    }

    var model = existing ?? new FsusNativeMenuItemModel { Header = label, Role = role };
    model.AccessibleName ??= model.Header ?? model.Command?.Label ?? label;
    if (role == FsusPlatformRole.Services && model.Items.Count == 0)
    {
      model.Items.Add(new FsusNativeMenuItemModel
      {
        Header = "No Services",
        AccessibleName = "No Services",
        Command = new FsusPlatformCommand(
          "app.services.empty",
          "No Services",
          FsusPlatformRole.Services)
        {
          IsEnabled = false,
        },
        Role = FsusPlatformRole.Services,
      });
    }

    return model;
  }

  private static void AppendSeparated(
    IList<FsusNativeMenuItemModel> destination,
    FsusNativeMenuItemModel item)
  {
    if (item.IsSeparator)
    {
      return;
    }

    if (destination.Count > 0 && !destination[^1].IsSeparator)
    {
      destination.Add(FsusNativeMenuItemModel.Separator());
    }
    destination.Add(item);
  }

  private static void AppendSeparated(
    IList<FsusNativeMenuItemModel> destination,
    IReadOnlyList<FsusNativeMenuItemModel> items)
  {
    var hasNonSeparator = false;
    for (var i = 0; i < items.Count; i += 1)
    {
      if (!items[i].IsSeparator)
      {
        hasNonSeparator = true;
        break;
      }
    }
    if (!hasNonSeparator)
    {
      return;
    }

    if (destination.Count > 0 && !destination[^1].IsSeparator)
    {
      destination.Add(FsusNativeMenuItemModel.Separator());
    }

    for (var i = 0; i < items.Count; i += 1)
    {
      var item = items[i];
      if (!item.IsSeparator)
      {
        destination.Add(item);
      }
    }
  }

  private static void NormalizeSeparators(IList<FsusNativeMenuItemModel> items)
  {
    for (var index = items.Count - 1; index >= 0; index--)
    {
      if (!items[index].IsSeparator)
      {
        continue;
      }

      if (index == 0 ||
          index == items.Count - 1 ||
          items[index - 1].IsSeparator)
      {
        items.RemoveAt(index);
      }
    }
  }

  private static List<FsusNativeMenuItemModel> SortTopLevelMenus(
    List<FsusNativeMenuItemModel> menus,
    bool includeApplication)
  {
    var result = new List<FsusNativeMenuItemModel>(menus.Count);
    for (var i = 0; i < menus.Count; i += 1)
    {
      var menu = menus[i];
      if (includeApplication || !IsApplicationMenu(menu))
      {
        NormalizeTopLevelRole(menu);
        result.Add(menu);
      }
    }

    // Stable insertion sort preserves relative order for equal ranks.
    for (var i = 1; i < result.Count; i += 1)
    {
      var current = result[i];
      var currentRank = TopLevelRank(current, includeApplication);
      var j = i - 1;
      while (j >= 0 && TopLevelRank(result[j], includeApplication) > currentRank)
      {
        result[j + 1] = result[j];
        j -= 1;
      }
      result[j + 1] = current;
    }
    return result;
  }

  private static void NormalizeTopLevelRole(
    FsusNativeMenuItemModel menu)
  {
    if (HeaderEquals(menu, "Application"))
    {
      menu.Role = FsusPlatformRole.Application;
    }
    else if (HeaderEquals(menu, "File"))
    {
      menu.Role = FsusPlatformRole.File;
    }
    else if (HeaderEquals(menu, "Edit"))
    {
      menu.Role = FsusPlatformRole.Edit;
    }
    else if (HeaderEquals(menu, "View"))
    {
      menu.Role = FsusPlatformRole.View;
    }
    else if (HeaderEquals(menu, "Window"))
    {
      menu.Role = FsusPlatformRole.Window;
    }
    else if (HeaderEquals(menu, "Help"))
    {
      menu.Role = FsusPlatformRole.Help;
    }
    menu.AccessibleName ??= $"{menu.Header} menu";
  }

  private static int TopLevelRank(
    FsusNativeMenuItemModel menu,
    bool includeApplication)
  {
    if (includeApplication && IsApplicationMenu(menu))
    {
      return 0;
    }
    if (IsFileMenu(menu))
    {
      return 10;
    }
    if (menu.Role == FsusPlatformRole.Edit ||
        HeaderEquals(menu, "Edit"))
    {
      return 20;
    }
    if (menu.Role == FsusPlatformRole.View ||
        HeaderEquals(menu, "View"))
    {
      return 30;
    }
    if (menu.Role == FsusPlatformRole.Window ||
        HeaderEquals(menu, "Window"))
    {
      return 50;
    }
    if (IsHelpMenu(menu))
    {
      return 60;
    }

    return 40;
  }

  private static bool IsApplicationMenu(FsusNativeMenuItemModel model) =>
    model.Role == FsusPlatformRole.Application ||
    HeaderEquals(model, "Application");

  private static bool IsMacApplicationRole(FsusPlatformRole role) =>
    role is FsusPlatformRole.About or
      FsusPlatformRole.Preferences or
      FsusPlatformRole.Services or
      FsusPlatformRole.Hide or
      FsusPlatformRole.HideOthers or
      FsusPlatformRole.ShowAll or
      FsusPlatformRole.Quit;

  private static bool IsMacWindowRole(FsusPlatformRole role) =>
    role is FsusPlatformRole.WindowMinimize or
      FsusPlatformRole.WindowZoom or
      FsusPlatformRole.WindowClose or
      FsusPlatformRole.WindowBringAllToFront;

  private static bool IsFileMenu(FsusNativeMenuItemModel model) =>
    model.Role == FsusPlatformRole.File ||
    HeaderEquals(model, "File");

  private static bool IsHelpMenu(FsusNativeMenuItemModel model) =>
    model.Role == FsusPlatformRole.Help ||
    HeaderEquals(model, "Help");

  private static bool IsWindowMenu(FsusNativeMenuItemModel model) =>
    model.Role == FsusPlatformRole.Window ||
    HeaderEquals(model, "Window");

  private static bool HeaderEquals(
    FsusNativeMenuItemModel model,
    string header) =>
    model.Header?.Equals(header, StringComparison.OrdinalIgnoreCase) == true;

  private static FsusNativeMenuItemModel CloneModel(
    FsusNativeMenuItemModel source)
  {
    var copy = CopyWithoutChildren(source);
    foreach (var item in source.Items)
    {
      copy.Items.Add(CloneModel(item));
    }
    return copy;
  }

  private static FsusNativeMenuItemModel CopyWithoutChildren(
    FsusNativeMenuItemModel source)
  {
    var copy = new FsusNativeMenuItemModel
    {
      Id = source.Id,
      Header = source.Header,
      AccessibleName = source.AccessibleName,
      AccessibleDescription = source.AccessibleDescription,
      Command = source.Command,
      Role = source.Role,
      IsSeparator = source.IsSeparator,
      IsRecentGroup = source.IsRecentGroup,
      OpenRecentAction = source.OpenRecentAction,
      ClearRecentAction = source.ClearRecentAction,
    };
    foreach (var recent in source.RecentItems)
    {
      copy.RecentItems.Add(recent);
    }
    return copy;
  }

  private static FsusShortcutPlatform ResolvePlatform(FsusShortcutPlatform platform)
  {
    if (platform != FsusShortcutPlatform.Auto)
    {
      return platform;
    }

    if (RuntimeInformation.IsOSPlatform(OSPlatform.OSX))
    {
      return FsusShortcutPlatform.macOS;
    }

    if (RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
    {
      return FsusShortcutPlatform.Windows;
    }

    return FsusShortcutPlatform.Linux;
  }

  private sealed class MenuCommandBinding(
    FsusNativeMenuBuilder owner,
    NativeMenuItem item,
    FsusPlatformCommand command,
    FsusPlatformRole role,
    FsusShortcutPlatform platform,
    string? accessibleName) : ICommand
  {
    public event EventHandler? CanExecuteChanged;

    public void Attach() => command.StateChanged += OnStateChanged;

    public void Detach() => command.StateChanged -= OnStateChanged;

    public bool CanExecute(object? parameter) =>
      command.IsEnabled &&
      (command.Command?.CanExecute(command.CommandParameter) ?? true);

    public void Execute(object? parameter) =>
      owner.ExecuteRoleOrCommand(role, platform, command);

    private void OnStateChanged(object? sender, EventArgs e)
    {
      CanExecuteChanged?.Invoke(this, EventArgs.Empty);
      item.Header = command.Label;
      item.IsEnabled = command.IsEnabled;
      item.IsChecked = command.IsChecked;
      item.ToggleType = (MenuItemToggleType)(int)command.ToggleType;
      item.Gesture = command.Gesture?.ToNativeMenuKeyGesture(platform);
      item.ToolTip = command.Description;
      FsusNativeMenuMetadata.Set(
        item,
        role,
        command.Id,
        accessibleName ?? command.Label);
    }
  }

  private sealed class RoleResponderCommand(
    IFsusMacOSNativeMenuAdapter adapter,
    FsusPlatformRole role) : ICommand
  {
    public event EventHandler? CanExecuteChanged
    {
      add { }
      remove { }
    }

    public bool CanExecute(object? parameter) => true;

    public void Execute(object? parameter) => adapter.TryExecuteRole(role);
  }

  private sealed class ActionCommand(Func<bool> canExecute, Action<object?> action)
    : ICommand
  {
    public event EventHandler? CanExecuteChanged;

    public bool CanExecute(object? parameter) => canExecute();

    public void Execute(object? parameter) => action(parameter);

    public void RaiseCanExecuteChanged() =>
      CanExecuteChanged?.Invoke(this, EventArgs.Empty);
  }
}
