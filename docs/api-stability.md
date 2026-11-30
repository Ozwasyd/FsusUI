# Public API Stability (FsusUI 2.0)

FsusUI 2.0 publishes a single pure-ESM package, `@ozwasyd/fsusui`, with 100%
native `Fsus*` surfaces. Legacy Element Plus compatibility entry points
(`@ozwasyd/element-plus`, `es/*`, `lib/*`, `dist/index.full.*`, `El*`, `--el-*`)
have been removed in 2.0.0; see [v1 → v2 Migration](./migration/v1-to-v2.md).

## Stability Levels

| Level              | Meaning                                                                    | Change policy                                                     |
| ------------------ | -------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Stable public API  | Documented, tested, and intended for production external use in 2.0.0+.    | Breaking changes require a major version and migration guide.     |
| Preview public API | Documented and intended for external use while stabilizing.                | Breaking changes require release notes and migration guidance.    |
| Experimental API   | Documented for early adopters; shape and defaults may evolve.              | Changes noted in release notes.                                   |
| Internal API       | Workspace packages (`@fsusui/*`), build scripts, fixtures, raw WASM files. | Not exported; may change without notice.                          |

## Package Entry Points (`@ozwasyd/fsusui`)

| Import path | Level | Notes |
| --- | --- | --- |
| `@ozwasyd/fsusui` | Stable public API | Main Vue 3.5 plugin (`createFsusUI`), all `Fsus*` core/form/data/navigation/overlay/primitive components, directives (`vFsusLoading`, `vFsusInfiniteScroll`, `vClickOutside`), services & app-bound hooks (`FsusMessage`, `useFsusMessage`, `createFsusMessageService`, `installFsusMessage`, `FSUS_MESSAGE_KEY`, `FsusNotification`, `FsusMessageBox`, `FsusLoadingService`), core helpers (`installFsusConfig`, `provideFsusConfig`, `useFsusConfig`), locales (`zhCN`, `en`), and `version`. Does **not** eagerly bundle Markdown or WASM. |
| `@ozwasyd/fsusui/core` | Stable public API | Zero-dependency utilities, date engine, config provider context, validation (native + Standard Schema v1), floating/focus/scroll primitives, `FsusResult<T>`, and theme-mode helpers. |
| `@ozwasyd/fsusui/icons` | Stable public API | `FsusIcon`, canonical core SVG icon set, `registerFsusIcon`, `registerFsusIcons`, and `createFsusIcon`. |
| `@ozwasyd/fsusui/motion` | Stable public API | Unified zero-dependency motion runtime: WAAPI, damped spring/drag/inertia physics, FLIP/scroll-reveal composables, `runViewTransition`, `useSharedElementMotion`, `FsusMotion` / `FsusTransition` / `FsusSharedElement`, directives (`vFsusMotion`, `vFsusScrollReveal`), tokens, presets, recipes, and governance checks. |
| `@ozwasyd/fsusui/markdown` | Stable public API | Decoupled `FsusMarkdownRenderer`, `FsusMarkdownEditor`, and Markdown editor/projection hooks. Optional peer dependencies (`katex`, `mermaid`, `shiki`) are loaded dynamically only when enabled. |
| `@ozwasyd/fsusui/wasm` | Experimental API | Accelerated data-sorting/filtering and Markdown WASM + JS fallback runtime (`initMarkdownRuntime`, `renderMarkdownResultWithRuntime`, `activateMarkdownFeatures`, projection/coordinate/search/embed engines). |
| `@ozwasyd/fsusui/theme` | Stable public API | `syncThemeMode`, `clearThemeMode`, `normalizeThemeMode`, and document theme-mode helpers. |
| `@ozwasyd/fsusui/locale` | Stable public API | Built-in `zhCN`, `en`, and `defineFsusLocale`. |
| `@ozwasyd/fsusui/result` | Stable public API | `FsusResult<T>`, `fsusOk`, `fsusErr`, `isFsusOk`, `isFsusErr`, and structured error helpers. |
| `@ozwasyd/fsusui/render-pipeline` | Experimental API | Render-budget, virtual-window, and scheduling primitives. |
| `@ozwasyd/fsusui/perception-challenge` | Stable public API | `FsusPerceptionChallenge`, `FsusPerceptionCharacterChallenge`, `FsusTextTaskChallenge`, `FsusLocalizationChallenge`, `FsusMicroInteractionChallenge`. |
| `@ozwasyd/fsusui/styles/fsus.css` | Stable public API | Single-layer (`@layer fsus.tokens, fsus.base, fsus.components, fsus.overrides`) production CSS for core components. |
| `@ozwasyd/fsusui/styles/markdown.css` | Stable public API | Opt-in CSS for `FsusMarkdownRenderer`, `FsusMarkdownEditor`, `.fsus-prose`, and `.fsus-markdown-embed`. |
| `@ozwasyd/fsusui/styles/*.css` | Stable public API | Granular stylesheets (`tokens.css`, `base.css`, `core.css`, `forms.css`, `overlays.css`, `data-nav.css`). |
| `@ozwasyd/fsusui/global` | Stable public API | Type-only Volar `GlobalComponents` declarations for `Fsus*` components. |

## Theme & Motion Token Stability

- Theme tokens are governed by [`spec/tokens/`](../spec/tokens/README.md) and
  [`docs/theme/tokens.md`](./theme/tokens.md). Only canonical `--fsus-*`
  variables are public.
- Motion tokens and budgets are tracked in [`docs/theme/motion.md`](./theme/motion.md).
- Internal workspace packages (`@fsusui/*`), `vue/internal/*`, and raw WASM
  binaries under `dist/wasm/*` are implementation details and not public API.
