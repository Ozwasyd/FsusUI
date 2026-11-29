---
'@ozwasyd/fsusui': patch
---

Resolve `2.0.0-preview.4` consumer regressions (`#1158`, `#1159`, `#1160`, `#1161`):

- Ship complete `--fsus-*` styles in `dist/styles/fsus.css` for all 32 previously unstyled exported primitives (operations/admin data, inbox, collection, confirmation, and utility components), structural sub-elements, and decoupled `FsusFormSection` / responsive `FsusSplitPane` (`#1158`).
- Wire `FsusMarkdownEditor` `useLocale()` to `FsusConfigProvider` via a shared `Symbol.for('fsus-config')` key with full built-in `zh-CN` / `en` dictionaries and custom locale merge, plus spaced pill styling for `.fsus-markdown-editor__command-more-count` (`#1159`).
- Isolate `.fsus-button` hover borders/backgrounds per variant, add `text-decoration: none` for `<FsusButton tag="a">`, and add orthogonal `tone?: FsusTone` support on `FsusButton` / `FsusButtonGroup` for quiet destructive inline actions (`variant="ghost" tone="danger"`) (`#1160`).
- Restore narrow-viewport `responsive="auto" | "scroll" | "stack"` support on `FsusTable` using `@container` stacked layout (with media fallback), injected `data-label` cell headers, resize-aware scroll edge affordances, and keyboard-focusable horizontal scroll regions (`#1161`).
