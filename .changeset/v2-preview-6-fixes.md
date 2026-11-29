---
'@ozwasyd/fsusui': patch
---

Resolve preview.6 component, token, layout, and motion regressions (#1165–#1171):

- **Tabs (`#1165`)**: Add a tracked sliding active indicator (`.fsus-tabs__indicator`) for `variant="line"`, smooth hover/active tab color transitions, compositor-only tab-pane enter transitions on tab switch without duplicate `[role="tabpanel"]` nodes, and `prefers-reduced-motion` / `ConfigProvider` motion collapse.
- **Select (`#1166`)**: Render `FsusSelect` as a single `<div class="fsus-select">` root so consumer scoped CSS (`data-v-*`) and attrs apply directly, and extract slot `<FsusOption>` / `<FsusOptionGroup>` metadata on initial/SSR render so closed selects show human labels before opening.
- **Site Header (`#1167`)**: Add optional `maxWidth` prop on `FsusSiteHeader` (forwarded from `FsusPublicShell`) and `--fsus-site-header-max-width` / `--fsus-site-header-padding-inline` tokens for aligning header rails with workspace content widths.
- **Layout Primitives (`#1168`)**: Add `borderless` mode to `FsusResourceList`, enable `flex: 1 1 auto` growth on `.fsus-collection-toolbar__start`, and add structured `title`/`description` props plus full-height vertical centering to `FsusEmptySelectionState` and `FsusInboxEmptyState`.
- **Subtree Density & Mode Tokens (`#1169`)**: Re-emit canonical token aliases (`--fsus-control-height`, `--fsus-motion-*`, dark theme aliases) inside every mode selector block in `scripts/token-pipeline.mjs` and `tokens.scss` so subtree `data-fsus-density="compact"|"spacious"` and `data-fsus-motion` overrides inherit accurately.
- **Radio & Checkbox Buttons (`#1170`)**: Style `FsusRadioButton` and `FsusCheckboxButton` with flex centering, canonical typography/size tokens, hover/focus/checked/disabled states, and connected button-group layout via scoped `:has(> .fsus-*-button)`.
- **Overlay Enter/Leave Motion (`#1171`)**: Wire declarative enter/leave transitions using canonical `--fsus-motion-*` tokens into `FsusDrawer` (placement-aware slide + scrim fade), `FsusDialog`, `FsusDropdown`, `FsusPopover`, and `FsusTooltip`, with zero SSR teleports when closed and clean `1ms` / `transform: none` collapse under `prefers-reduced-motion: reduce` and `ConfigProvider` motion modes (`reduced` / `disabled`).
