---
'@ozwasyd/fsusui': patch
---

Preserve Vue 3 reactive dependency tracking reads in built ESM bundles by
disabling Rollup `propertyReadSideEffects: false` in the package builder and
hardening reactive version/slot-generation reads in `FsusSelect`,
`FsusSelectSlotList`, `FsusTableBodySection`, `FsusTabs`, `FsusCascaderPanel`,
`FsusTree`, `@ozwasyd/fsusui/icons`, `@ozwasyd/fsusui/render-pipeline`,
`@ozwasyd/fsusui/markdown`, and theme reflow suppression. Fixes slotted
`FsusSelect` keyboard `ArrowDown + Enter` selection regression in
`2.0.1-preview.1`.
