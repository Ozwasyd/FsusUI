---
'@ozwasyd/fsusui': patch
'FsusUI.Avalonia': patch
'FsusUI.Avalonia.Themes': patch
---

Further optimize Web (WASM string sorting/buffers, Markdown table commands/input intent/syntax context/metrics/live-visual/clipboard, Vue fine-grained provide contexts, Select/Cascader/Table/Tree/Core render-pipeline/Motion) and Avalonia/.NET (Markdown coalesced transactions & aggregate PositionMap, CodeEditor/ProjectionSurface/VirtualList viewport reuse, Descriptions/ContextMenu/RadioGroup/Menu/Input/ButtonGroup/TimeSelect/Tree/Select/Autocomplete/CommandPalette/Collapse/DataTable/OverlayHost O(1)/incremental updates) runtime complexity and allocations without changing visual output, UX behavior, or public APIs.
