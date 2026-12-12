---
"FsusUI.Avalonia": patch
---

Reduce memory used by Markdown position maps for large edit batches by storing cumulative offsets and deletion counts once per pair of edits.
