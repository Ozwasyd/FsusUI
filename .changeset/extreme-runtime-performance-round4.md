---
"@ozwasyd/fsusui": patch
---

Optimize runtime performance and tree-shaking across Web/WASM, Markdown Editor/Renderer, Vue components/core/motion, and Avalonia/.NET controls (Round 4):

- **Tree-Shaking & Bundle Size**: Flatten SFC prop-spread literals in pure annotations, mark service/runtime initializers pure, and migrate 27 internal component icon sites to static `FsusIcon*` components (reducing single-component `FsusBadge` bundle size by >22x and `FsusInput` by >3x).
- **WASM SIMD128 & Markdown Bridge**: Add SIMD128 ASCII nibble classifiers, case-insensitive `(b | 0x20)` filter fast paths, zero-copy table row parsing, and fused binary-tape syntax projection decoding.
- **Markdown Editor & Renderer**: Replace O(N) range scans with O(log N + K) prefix-max binary search, cache immutable projection visuals/outlines/coordinates via `WeakMap`, lazy-evaluate language-tool anchor maps, and coalesce renderer heavy-feature lifecycle metrics.
- **Vue Core, Motion & Components**: Accept getter functions in `useFsusSize`/`useFsusLocale`/`useFsusZIndex`, defer closed-overlay subscriptions, skip empty `WeakMap` clones on flat objects, optimize color math and motion budget fast paths, and eliminate redundant form/table/tree/picker/navigation reactive allocations.
- **Avalonia / .NET**: Add pure-scroll container reuse and recycled `FsusCommandPalette` row slots, O(1) `FsusTabs.SelectKey` guard, single-field `FsusForm.ValidateFieldAsync` index, incremental `FsusCodeEditorPresentation` `TextLayout` retention, zero-allocation `FsusShortcutGesture` formatting, O(V) virtualized `FsusSelect` scroll sync, lazy `FsusMarkdownEditor` projection/coordinate updates, and single-pass `FsusComponentClasses` syncing.
