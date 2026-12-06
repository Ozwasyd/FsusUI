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

public class FsusDrawer : FsusModalSurface
{
  public static readonly StyledProperty<FsusDrawerPlacement> PlacementProperty =
    AvaloniaProperty.Register<FsusDrawer, FsusDrawerPlacement>(
      nameof(Placement),
      FsusDrawerPlacement.Right);

  public FsusDrawer() : base("fsus-drawer")
  {
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Window);
    SyncState();
  }

  public FsusDrawerPlacement Placement
  {
    get => GetValue(PlacementProperty);
    set => SetValue(PlacementProperty, value);
  }

  protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
  {
    base.OnPropertyChanged(change);

    if (change.Property == PlacementProperty)
    {
      SyncState();
    }
  }

  private static readonly string[] DrawerPlacementClasses =
  [
    "fsus-drawer-left",
    "fsus-drawer-right",
    "fsus-drawer-top",
    "fsus-drawer-bottom",
  ];

  protected override void SyncState()
  {
    base.SyncState();
    var activePlacement = Placement switch
    {
      FsusDrawerPlacement.Left => DrawerPlacementClasses[0],
      FsusDrawerPlacement.Top => DrawerPlacementClasses[2],
      FsusDrawerPlacement.Bottom => DrawerPlacementClasses[3],
      _ => DrawerPlacementClasses[1],
    };
    for (var i = 0; i < DrawerPlacementClasses.Length; i += 1)
    {
      if (!ReferenceEquals(DrawerPlacementClasses[i], activePlacement))
      {
        FsusComponentClasses.Ensure(this, DrawerPlacementClasses[i], false);
      }
    }

    FsusComponentClasses.Ensure(this, activePlacement, true);
    AutomationProperties.SetControlTypeOverride(this, AutomationControlType.Window);
    AutomationProperties.SetClassNameOverride(this, "Drawer");
  }

  private static string PlacementName(FsusDrawerPlacement placement) =>
    placement switch
    {
      FsusDrawerPlacement.Left => "left",
      FsusDrawerPlacement.Top => "top",
      FsusDrawerPlacement.Bottom => "bottom",
      _ => "right",
    };
}
