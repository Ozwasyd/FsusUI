---
'@ozwasyd/fsusui': patch
---

Wire `fsus-floating` enter/leave motion transitions and smooth single-chevron rotation across `FsusSelect` and all form picker popups (#1172):

- **Floating Popup Motion**: Wrap `FsusSelect`, `FsusAutocomplete`, and `FsusCascader` popups in `<Transition name="fsus-floating" appear @after-leave="onAfterLeave">` using the `portalMounted` lifecycle (zero closed SSR teleports), forwarding `data-placement` and `data-fsus-motion` alongside popover-backed pickers (`FsusColorPicker`, `FsusDatePicker`, `FsusTimePicker`, `FsusTimeSelect`, `FsusTreeSelect`).
- **Rotating Chevron**: Replace hard-swapped `arrow-up` / `arrow-down` icons in `FsusSelect`, `FsusCascader`, `FsusTreeSelect`, and `FsusTimeSelect` with a single `.fsus-select__chevron` icon that smoothly rotates `180deg` on `[data-open]` using `--fsus-motion-control-fast` and `--fsus-motion-standard`.
- **Reduced Motion & Trigger Parity**: Collapse popup and chevron transition durations to `1ms` (with `transform: none` on popup settle while preserving final rotated chevron orientation) under `prefers-reduced-motion: reduce` and `FsusConfigProvider` `motion.mode` (`reduced` / `disabled`), and align `data-open`, `aria-expanded`, and optional `teleported` props across form pickers.
