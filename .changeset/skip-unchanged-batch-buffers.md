---
"FsusUI.Avalonia": patch
---

Reduce Markdown editor transaction allocations. Unchanged and rejected batches no longer allocate a document buffer. Valid batches write the result directly and build inverse edits only when the transaction records history.
