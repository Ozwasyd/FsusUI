# Release Channel Notes

> **Role:** Release-channel status and consumer-facing notes
> **Authority:** Informational; package and publishing rules remain in `../policy/`

FsusUI 2.0.0 promotes the Web/Vue `@ozwasyd/fsusui` package to the `latest`
stable release channel, while `preview` and `next` channels continue to carry
prereleases and Avalonia/.NET NuGet packages remain in Preview.

## Release Status

```text
Web/Vue package (@ozwasyd/fsusui): 2.0.1 Stable (dist-tag: latest)
Avalonia/.NET NuGet packages: Preview (docs/releases/policy/nuget.md)
Experimental Web subpaths: @ozwasyd/fsusui/wasm, @ozwasyd/fsusui/render-pipeline
```

Documented components, package entry points, theme tokens, and motion tokens are
classified in [`docs/api-stability.md`](../../api-stability.md),
[`docs/theme/tokens.md`](../../theme/tokens.md), and
[`docs/theme/motion.md`](../../theme/motion.md).

## Available Packages

| Package or path                          | Status               | Notes                                                     |
| ---------------------------------------- | -------------------- | --------------------------------------------------------- |
| `@ozwasyd/fsusui`                        | Stable public API    | Main pure-ESM Vue 3.5+ component package.                 |
| `@ozwasyd/fsusui/icons`                  | Stable public API    | Lean inline-SVG icon registry (`FsusIcon`, `registerFsusIcon`). |
| `@ozwasyd/fsusui/motion`                 | Stable public API    | Zero-dependency unified motion runtime.                   |
| `@ozwasyd/fsusui/markdown`               | Stable public API    | Decoupled Markdown renderer/editor (optional peer deps).  |
| `@ozwasyd/fsusui/styles/fsus.css`        | Stable public API    | Single-layer canonical `--fsus-*` theme stylesheet.       |
| `@ozwasyd/fsusui/styles/markdown.css`    | Stable public API    | Opt-in Markdown renderer/editor stylesheet.               |
| `@ozwasyd/fsusui/render-pipeline`        | Experimental API     | Render budget and adapter primitives.                     |
| `@ozwasyd/fsusui/wasm`                   | Experimental API     | Public WASM wrapper; generated internals are unsupported. |

Internal workspace packages (`@fsusui/*` and `vue/internal/*`) are not public API.

## Installation

Distribution uses GitHub Packages:
`https://npm.pkg.github.com/` (requires a token with `read:packages` and
`@ozwasyd:registry=https://npm.pkg.github.com/`).

```bash
pnpm install @ozwasyd/fsusui
```

Consumer usage:

```ts
import { createApp } from 'vue'
import FsusUI from '@ozwasyd/fsusui'
import '@ozwasyd/fsusui/styles/fsus.css'
import App from './App.vue'

createApp(App).use(FsusUI).mount('#app')
```

The npm registry publishing policy is documented in
[`docs/releases/policy/npm-registry.md`](../policy/npm-registry.md).

## Known Limitations

- Legacy Element Plus compatibility (`@ozwasyd/element-plus`, `El*`, `.el-*`,
  `--el-*`, CJS `lib/`, UMD bundles) is permanently retired in 2.0.0; see
  [`docs/migration/v1-to-v2.md`](../../migration/v1-to-v2.md).
- Minimum runtime target is ES2022+ (pure ESM) and Vue 3.5+.
- Undocumented internal paths, build internals, generated WASM files, and
  `@fsusui/*` / `vue/internal/*` packages are unsupported.
- `@ozwasyd/fsusui/wasm` and `@ozwasyd/fsusui/render-pipeline` remain
  experimental APIs.
- Avalonia/.NET NuGet packages remain in Preview until full Contract V2
  alignment completes.

## Release Verification Evidence

| Evidence                | Status                                                                 |
| ----------------------- | ---------------------------------------------------------------------- |
| Secret and history scan | Historical baseline in `docs/releases/evidence/public-preview/secret-history-scan.md`. |
| Asset scan              | Historical baseline in `docs/releases/evidence/public-preview/asset-scan.md`. |
| Package dry-run audit   | Automated on every release via `package:candidate:verify` and `verify-v2-consumer-candidate.mjs`. |
| Consumer install test   | Automated pre-publish (`consumer-verify`) and post-publish (`verify-published-consumer-contracts`). |
| Provenance plan         | Recorded in `docs/releases/evidence/npm-public-preview/provenance.md`. |

Version tags determine dist-tags: stable `X.Y.Z` releases publish to `latest`,
`preview` prereleases publish to `preview`, and `alpha` / `beta` / `rc` /
`next` prereleases publish to `next`.
