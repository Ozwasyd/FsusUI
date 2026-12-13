# @ozwasyd/fsusui

## 2.0.2

### Patch Changes

- Support inline `$...$` and `$$...$$` LaTeX syntax alongside `\(...\)` and `\[...\]`, fix nested inline LaTeX inside emphasis (`*`/`_` containing math operators/subscripts), inline links (`[...](url)`), GFM tables (preserving backslashes and pipes inside math), and footnotes without currency false positives, and fix per-unit KaTeX heavy-feature lifecycle identity mapping for multiple inline formulas in `FsusMarkdownRenderer`.
- Reduce Markdown editor coordinate, outline navigation, selection, grapheme segmentation, and undo/redo history work across large documents and edit batches. [#1184](https://github.com/Ozwasyd/FsusUI/pull/1184) · [#1185](https://github.com/Ozwasyd/FsusUI/pull/1185) · [#1187](https://github.com/Ozwasyd/FsusUI/pull/1187) · [#1193–#1195](https://github.com/Ozwasyd/FsusUI/compare/79c21d247c...6b5dbe5072) · [#1200](https://github.com/Ozwasyd/FsusUI/pull/1200) · [#1201](https://github.com/Ozwasyd/FsusUI/pull/1201) · [#1203](https://github.com/Ozwasyd/FsusUI/pull/1203)
- Reduce initial rendering and interaction work for large virtualized Tree, Table, Transfer, and Select lists. [#1186](https://github.com/Ozwasyd/FsusUI/pull/1186) · [#1190](https://github.com/Ozwasyd/FsusUI/pull/1190) · [#1192](https://github.com/Ozwasyd/FsusUI/pull/1192) · [#1202](https://github.com/Ozwasyd/FsusUI/pull/1202)

## 2.0.1

### Patch Changes

- Improve rendering and large-input handling for Select, Cascader, Tree, Transfer, Table, and virtual lists. [#1181](https://github.com/Ozwasyd/FsusUI/pull/1181) · [#1182](https://github.com/Ozwasyd/FsusUI/pull/1182)
- Reduce Markdown editing, search, reference rendering, and WASM overhead. Improve ESM tree shaking and split WASM compute exports so consumers load less code. [#1174–#1178](https://github.com/Ozwasyd/FsusUI/compare/v2.0.0...v2.0.1-preview.1) · [#1181](https://github.com/Ozwasyd/FsusUI/pull/1181) · [#1182](https://github.com/Ozwasyd/FsusUI/pull/1182)
- Preserve Vue reactivity in bundled components, including keyboard selection in slotted Select controls. [#1180](https://github.com/Ozwasyd/FsusUI/pull/1180)
- Keep Markdown render results immutable in production bundles so code highlighting, math, and diagrams render correctly.

## 2.0.1-preview.2

> Replaces `2.0.1-preview.1` on the `preview` channel.

### Bug Fixes

- **Build & Reactivity**: Switched Rollup `treeshake.propertyReadSideEffects` from `false` to `true` in `@fsusui/build` and hardened reactive dependency-tracking reads across `FsusSelect`, `FsusSelectSlotList`, `FsusTableBodySection`, `FsusTabs`, `FsusCascaderPanel`, `FsusTree`, `@ozwasyd/fsusui/icons`, `@ozwasyd/fsusui/render-pipeline`, `@ozwasyd/fsusui/markdown`, and theme reflow suppression so bundlers cannot strip Vue 3 getter/Proxy dependency reads. Fixes the slotted `FsusSelect` keyboard `ArrowDown + Enter` selection regression caught in `2.0.1-preview.1` post-publish consumer contracts.
- **Verification**: Added compiled-bundle reactive tracking assertions in `scripts/verify-v2-consumer-candidate.mjs` so pre-publish `consumer-verify` rejects stripped reactive reads before publication.

## 2.0.1-preview.1

### Patch Changes

- **Web WASM & Markdown Engine Performance (#1174–#1178)**:
  - Optimized C++ WASM Markdown rendering and syntax collection (`-Os -flto`, SIMD128 ASCII nibble classifiers, iterative `render_blockquote` / `render_paragraph_group_known`, bounded recursion guards, O(N) emphasis delimiter tracking, zero-copy table row parsing, fused binary-tape syntax projection decoding, and poisoned WASM singleton reset on `WebAssembly.RuntimeError`).
  - Reduced Markdown editor/renderer hot-path overhead with `O(log N + K)` prefix-max binary search, `WeakMap`-cached immutable projections/outlines/coordinates, windowed base-visual and focus-overlay caches, on-demand projection/language-tool/toolbar evaluation on source-mode keystrokes, and block-strided `deriveMarkdownEditorChange` diffing.
- **ESM Tree-Shaking & Bundle Splitting (#1174–#1178)**:
  - Added `/*#__PURE__*/` annotations across runtime/service initializers and heavy-feature gateway compilation, migrated internal component icon usages to static `FsusIcon*` imports, decoupled button base from icon/badge barrels, and split `markdown-core-runtime` / per-chunk `export *` public facades for `@ozwasyd/fsusui/markdown` so renderer-only bundles exclude editor projection and embedded WASM chunks.
- **Vue Core, Motion & Component Runtime (#1174–#1178)**:
  - Isolated `FsusTable` head/body/foot render subtrees and added keyed slot-free row caching across `FsusTable`, `FsusTree`, `FsusSelect`, and `FsusCascaderPanel`; added `v-memo` guards to `FsusDatePicker` and `FsusTimePicker`; accepted getter functions in `useFsusSize`/`useFsusLocale`/`useFsusZIndex`; deferred closed-overlay subscriptions; and coalesced motion runtime snapshots.
- **Avalonia / .NET Runtime (#1174–#1178)**:
  - Optimized Markdown editor transactions, immutable 2-piece gap-offset document mapping, `ReadOnlySpan` / `SearchValues` parsers and PDF verification, virtualized `FsusTreeV2` row recycling, `FsusTableV2` fixed-column locator preservation, and `O(1)` / recycled-container hot paths across controls and shells.
- **Maintenance**: Replaced the retired `'element-plus'` package name in `.changeset/avalonia-aot-library-contract.md` with the canonical Avalonia package names (`FsusUI.Avalonia`, `FsusUI.Avalonia.Themes`, `FsusUI.Avalonia.Icons`).

## 2.0.0

### Major Changes

- **BREAKING**: Permanently retired Element Plus compatibility (`@ozwasyd/element-plus`, `El*`, `.el-*`, `--el-*`, CommonJS `lib/`, and legacy UMD bundles). See [`docs/migration/v1-to-v2.md`](../../docs/migration/v1-to-v2.md) for the complete v1 → v2 migration checklist.
- **Native Pure-ESM Vue 3.5+ Component System**: Rebuilt `@ozwasyd/fsusui` as a standalone pure-ESM (`ES2022+`) library with 100% native `Fsus*` components, `<fsus-*>` tags, `.fsus-*` classes, `data-*` state attributes, single-layer `@layer fsus.*` canonical `--fsus-*` tokens, and `@floating-ui/dom` as the sole published runtime dependency.
- **Decoupled Subpaths & Zero-Dep Runtimes**:
  - `@ozwasyd/fsusui/icons`: Lean inline-SVG icon registry with `FsusIcon`, `registerFsusIcon`, `registerFsusIcons`, and `createFsusIcon`.
  - `@ozwasyd/fsusui/motion`: Unified zero-dependency motion runtime (WAAPI, damped spring physics, FLIP, scroll reveal, view transitions) without `gsap` or `motion-dom`.
  - `@ozwasyd/fsusui/markdown` & `@ozwasyd/fsusui/wasm`: Decoupled Markdown rendering/editing and WASM acceleration with `katex`, `mermaid`, and `shiki` isolated as optional `peerDependencies`.
  - Native `Date` + `Intl.DateTimeFormat` date/time pickers without `dayjs`; built-in `zhCN` / `en` locales + `defineFsusLocale()` via `@ozwasyd/fsusui/locale`.
- **Component Consolidations**: Unified `FsusTable`, `FsusSelect`, and `FsusTree` with automatic `virtualThreshold` virtualization, plus unified `FsusTooltip`/`FsusPopover`, `FsusEmptyState`, and `FsusPageHeader`.
- **Release Scope**: `2.0.0` promotes the Web/Vue `@ozwasyd/fsusui` package (`latest` dist-tag) to stable GA; `@ozwasyd/fsusui/wasm` and `@ozwasyd/fsusui/render-pipeline` remain experimental APIs, and Avalonia/.NET NuGet packages remain in Preview.

### Features & Improvements

- **Motion & Overlay Polish (#1165, #1171, #1172)**:
  - Wired canonical `--fsus-motion-*` enter/leave transitions into `FsusDrawer` (placement-aware slide + scrim fade), `FsusDialog`, `FsusDropdown`, `FsusPopover`, `FsusTooltip`, `FsusSelect`, `FsusAutocomplete`, `FsusCascader`, and all form pickers (`FsusColorPicker`, `FsusDatePicker`, `FsusTimePicker`, `FsusTimeSelect`, `FsusTreeSelect`), with single rotating `.fsus-select__chevron` indicators and `1ms` / `transform: none` collapse under `prefers-reduced-motion: reduce` and `FsusConfigProvider` motion modes (`reduced` / `disabled`).
  - Added sliding active indicator (`.fsus-tabs__indicator`) and compositor-only pane enter transitions to `FsusTabs`.
- **Layout, Table & Primitive Ergonomics (#1153, #1158, #1160, #1161, #1167, #1168, #1170)**:
  - Decomposed `FsusTable` internals into column/row models, state, and rendering (`#1153`), and added narrow-viewport `responsive="auto" | "scroll" | "stack"` support with `@container` stacking, `data-label` cell headers, and keyboard-focusable horizontal scroll regions (`#1161`).
  - Added orthogonal `tone?: FsusTone` support and isolated variant hover states / anchor underline resets on `FsusButton` and `FsusButtonGroup` (`#1160`).
  - Shipped complete `--fsus-*` styles for all exported primitives, `FsusRadioButton`, and `FsusCheckboxButton` (`#1158`, `#1170`); added `maxWidth` on `FsusSiteHeader` / `FsusPublicShell` (`#1167`), `borderless` mode on `FsusResourceList`, flex-grow toolbar start, and structured `title`/`description` props on empty-selection primitives (`#1168`).
- **Application Isolation & Packaging (#1143, #1148, #1151, #1152, #1157)**:
  - Isolated `createFsusUI()` configuration (`FSUS_CONFIG_KEY`) and `FsusMessage` (`useFsusMessage`, `createFsusMessageService`, `installFsusMessage`, `FSUS_MESSAGE_KEY`) per Vue app instance with `AppContext` propagation and automatic `app.onUnmount()` teardown (`#1151`, `#1152`).
  - Bundled compiled ESM Markdown renderer/parser workers (`dist/workers/*`), rewrote packaged `import.meta.url` WASM targets (`#1143`, `#1148`), and bridged consumer-bundled optional Markdown loaders (`katex`, `mermaid`, `shiki`) into the isolated rendering frame (`#1157`).
  - Included `LICENSE` and `NOTICE` in the published npm package tarball alongside `README.md`.

### Bug Fixes

- **Zero `--el-*` GA Closeout**: Replaced residual `--el-*` CSS custom properties in the WASM Mermaid SVG renderer (`markdown_mermaid.cpp`, fixing dark-mode SVG theming) and `FsusMarkdownEditor` live viewport composable (`use-editor-live-viewport.ts`) with canonical `--fsus-*` tokens, updated `markdown-editor-chrome-stability.ts` for native `FsusMarkdownRenderer` / `.fsus-markdown-editor__preview` selectors, removed orphan V1 `_public-shell.scss`, and restored the `governance:motion` adoption fixture.
- **Tokens & Themes (#1169)**: Re-emitted canonical token aliases inside dark mode, density (`compact` / `spacious`), and motion (`reduced` / `disabled`) selector blocks so subtree overrides inherit accurately.
- **Forms, Selection & Primitives (#1144–#1146, #1154, #1162, #1163, #1166)**:
  - Fixed Vue SSR safety for closed Teleports in `FsusSelect`, `FsusCascader`, `FsusDropdown`, and form popups (`#1144`); made `FsusSelect` single-root with initial/SSR slot `<FsusOption>` label extraction (`#1166`).
  - Wired `FsusFormItem` ARIA linkage (`id`, `aria-labelledby`, `aria-describedby`, `aria-invalid`, Space-to-open) to `FsusSelect` (`#1145`), forwarded native attributes & typed `id` on `FsusInput` (`#1146`, `#1154`), and added unique `FsusTabs` ARIA tab/panel IDs (`#1149`).
  - Fixed `FsusTag` / `FsusCheckTag` intrinsic width in flex-column/grid layouts (`#1162`), `FsusConversationContextBar` empty-title gap and alignment (`#1163`), and `FsusCopyableDetail` clipboard availability guards with localized `role="status"` announcements (`#1150`).
- **Overlays & Markdown Editor (#1155, #1156, #1159, #1164)**:
  - Linked `FsusMessageBox` `role="alertdialog"` to title/body via `aria-labelledby` / `aria-describedby` (`#1155`) and enforced LIFO top-overlay Escape & focus-trap isolation (`#1156`).
  - Bound `FsusMarkdownEditor` locale to `FsusConfigProvider` (`#1159`), matched toolbar overflow measurement probes to live command button geometry, and shipped complete canonical `--fsus-*` editor sub-element styles (`#1164`).

## 2.0.0-preview.2

### Major Changes

- Retired all remaining V1 Element Plus paths, legacy Playwright 6-owner workflows/configs/orchestrators, legacy `theme-chalk` / `icons-vue` / `gulp` / `rollup` scripts, and V1 consumer/baseline fixtures.
- Unified cross-platform Markdown runtime identity to `@ozwasyd/fsusui/markdown` across Web contracts, Avalonia `FsusMarkdownProjectionProducerContract.CanonicalRuntimeIdentity`, and semantic baselines.
- Modernized CI readiness aggregation (`ci-readiness`, `ci-profile`, `check-readiness-workflow-policy`), dependency governance (`required-checks.json`, `update-surface.json`, `test-deps-*`), boundary tests (`vue/tests/boundary/`), and token traceability paths (`vue/packages/theme/src/generated/`).

### Bug Fixes

- **WASM Packaging (#1143)**: Rewrote emitted `import.meta.url` WASM loader/binary references in `dist/*.mjs`, `dist/chunks/*.mjs`, and `dist/workers/*.mjs` to resolve packaged `dist/wasm/*` assets cleanly in both Node and unmodified Vite builds, enforced by a strict post-build URL-target gate in `prepare-npm-package.mjs`.
- **Markdown Workers & Render Pipeline (#1148)**: Bundled compiled self-contained ESM Markdown renderer and parser workers under `dist/workers/`, propagated Vite-resolved worker and WASM asset URLs across the broker/parser boundary, and updated default render-pipeline component policies from `El*` to canonical `Fsus*` names (`FsusMarkdownRenderer`, `FsusSelect`, `FsusTable`, `FsusTree`, `FsusScrollbar`, `FsusMessage`, etc.).
- **SSR Teleport Safety (#1144)**: Rendered `Teleport` conditionally with array children only when open in `FsusSelect`, `FsusCascader`, and `FsusDropdown` so closed controls render cleanly in Vue SSR without throwing, and updated `docs/guide/ssr.md` for `@ozwasyd/fsusui` 2.0.0.
- **Form Combobox Accessibility (#1145)**: Exposed `labelId`, `errorId`, and `hasLabel` from `FsusFormItem`, wired `id`, `aria-labelledby`, `aria-invalid`, and `aria-describedby` onto `FsusSelect`'s combobox (preserving explicit `aria-label` overrides), focused non-native controls on `<label>` click, and enabled `Space` to open closed comboboxes.
- **Native Input Attribute Forwarding (#1146)**: Set `inheritAttrs: false` on `FsusInput` to keep `class`/`style` on the wrapper while forwarding `id`, `aria-*`, `required`, `inputmode`, and other native attributes directly onto `<input>` and `<textarea>`.
- **Tabs ARIA Linkage (#1149)**: Generated per-instance unique tab and panel IDs via `useFsusId('tabs')` and bound `id` + `aria-controls` on `[role="tab"]` with matching `id` + `aria-labelledby` on `[role="tabpanel"]`.
- **Copyable Detail Clipboard Handling (#1150)**: Checked `navigator.clipboard?.writeText` availability explicitly before reporting success, added `copy`/`copyError` emits, localized labels (`zhCN`/`en` + `copyLabel`/`copiedLabel`/`copyErrorLabel` props), explicit error status state, and an external `role="status"` live region with VoiceOver repeat-announcement handling.
- **Migration Documentation (#1147, #1149)**: Updated `docs/migration/v1-to-v2.md` to document `virtualThreshold` automatic virtualization (`FsusTable`, `FsusSelect`, `FsusTree`) with examples and the `FsusTabs` inactive-pane unmount lifecycle.

## 2.0.0-preview.1

### Major Changes

- **BREAKING**: Permanently retired Element Plus compatibility (`@ozwasyd/element-plus`, `El*`, `.el-*`, `--el-*`, CommonJS `lib/`, and legacy UMD bundles).
- Pure ESM (`ES2022+`) `@ozwasyd/fsusui` package with native Vue 3.5+ `Fsus*` components, single-layer `--fsus-*` theme tokens, lean inline-SVG icon registry (`@ozwasyd/fsusui/icons`), zero-dependency unified motion (`@ozwasyd/fsusui/motion`), decoupled `@ozwasyd/fsusui/markdown` & `@ozwasyd/fsusui/wasm` subpaths with optional peer dependencies (`katex`, `mermaid`, `shiki`), and native `Date` + `Intl` date/time pickers.
- Rewrote visual regression, cross-platform `conformance:v2` Web ↔ Avalonia alignment, and standalone published consumer-contract suites natively for FsusUI 2.0.0.

### Bug Fixes

- Fixed vertical alignment and logical spacing for `.fsus-button__icon`, `.fsus-button__label`, `.fsus-icon`, and `.fsus-icon--left` / `.fsus-icon--right` across prop-based and inline-slot button icons.
- Omitted empty `style` attribute on `FsusIcon` during Vue SSR to preserve strict CSP (`style-src-attr 'none'`) compliance.
