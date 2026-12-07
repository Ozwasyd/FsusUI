---
'FsusUI.Avalonia': patch
'FsusUI.Avalonia.Themes': patch
'FsusUI.Avalonia.Icons': patch
---

Publish the three Avalonia packages with an explicit AOT-compatible library
boundary, warning-free trimming/AOT analyzer gates, normal AXAML/theme/icon
resource reachability, and precise package documentation. This does not claim
or replace final RID-specific Native AOT application publish/run evidence.
