---
"@ozwasyd/fsusui": patch
---

Reduce repeated work in Select filtering, Tree checkbox propagation, and Markdown editing, search, and reference rendering. Avalonia code highlighting skips previously scanned invalid links, and virtual lists and tables defer allocating size indexes until a measurement differs from the estimate.

Reuse completed line measurements for Markdown typewriter scrolling. Shorten the Markdown renderer's common inline path and prune repeated collapsed reference lookups against the document's definitions. Avoid per-step diagnostic counting when Avalonia's virtual size index looks up measured rows.
