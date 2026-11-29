---
'@ozwasyd/fsusui': patch
---

Fix FsusUI 2.0.0-preview.4 downstream regressions (#1162, #1163, #1164):

- **FsusTag & FsusCheckTag intrinsic width (#1162)**: Added `inline-size: fit-content; max-inline-size: 100%` to `.fsus-tag, .fsus-check-tag` so tags stay compact at their intrinsic content width inside flex-column (including `FsusResourceListItem`) and CSS Grid containers while preserving vertical centering in horizontal flex rows.
- **FsusConversationContextBar empty title & alignment (#1163)**: Conditionally omitted `.fsus-conversation-context__title` when `title` is empty/omitted and changed `.fsus-conversation-context` to `justify-content: flex-start` with `margin-inline-end: auto` on `__title`, eliminating phantom leading flex gaps and splayed mobile metadata.
- **FsusMarkdownEditor overflow probes & sub-element CSS (#1164)**: Matched `.fsus-markdown-editor__command-measure-item` and `.fsus-markdown-editor__command-measure-more` to the exact box-model, typography, padding, border, and gap rules of `.fsus-markdown-editor__command` / `__command-more` so `measureToolbarOverflow()` accurately moves overflowing mobile commands into the `Format tools` tray without clipping, and shipped canonical `--fsus-*` CSS rules for all remaining `FsusMarkdownEditor` sub-elements (`search-*`, `palette-*`, `paste-*`, `property-*`, `table-*`, `attachment-*`, `media-*`, `live-token`, `command-tray-action`).
