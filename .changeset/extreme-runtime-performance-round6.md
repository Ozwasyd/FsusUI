---
"@ozwasyd/fsusui": patch
---

Round 6 final performance convergence optimizations across WASM, ESM chunk splitting, Vue components, and Avalonia/.NET (zero visual, UX, or public API changes):

- **WASM Markdown & Stack Safety**: Eliminated quadratic `O(N²)` rescanning in `scan_emphasis_close_tracked` (C++ WASM + JS live-reveal mirror) when unmatched emphasis delimiters interleave with matched single-backtick code spans; added bounded recursion guards for deeply nested Markdown blocks/inlines and LaTeX rows; reset poisoned WASM engine singleton state on `WebAssembly.RuntimeError`.
- **ESM Bundle Splitting**: Separated `FsusMarkdownRenderer` runtime entry wrappers into `markdown-core-runtime`, annotated heavy feature gateway policy compilation with `/*#__PURE__*/`, and emitted per-chunk `export *` public facades for `@ozwasyd/fsusui/markdown` so `esbuild --splitting` no longer hoists editor projection and embedded WASM chunks into renderer-only initial bundles (-227 KB min, 3.24x smaller).
- **Vue Markdown Editor**: Eliminated eager projection rebuilds on source-mode keystrokes across slash trigger detection, contextual popover mounting, language-tools initialization, media/table cell probes, live syntax reveal, and closed command surfaces; accelerated `deriveMarkdownEditorChange` with 4096-char block-strided prefix/suffix scanning.
- **Vue UI Components**: Isolated `FsusTable` head/body/foot render subtrees and added Vue `vnode.memo`-backed keyed slot-free row caching across `FsusTable`, `FsusTree`, `FsusSelect`, and `FsusCascaderPanel` with hoisted reactive reads; isolated `FsusOption` selection tracking and slotted option lists in `FsusSelect`; added column/grid `v-memo` guards to `FsusTimePicker` and `FsusDatePicker`.
- **Avalonia / .NET**: Virtualized `FsusTreeV2` row realization with in-place row recycling (`32x–103x` faster `RefreshView` on 10k nodes with `14x–177x` lower allocation) and converted `FsusWebViewAdapter` PDF verification to zero-copy `ReadOnlySpan<byte>` (`3.4x` faster, `880x` less allocation).
