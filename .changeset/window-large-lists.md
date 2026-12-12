---
"@ozwasyd/fsusui": patch
---

Reduce initial rendering work for large Tree, Table, Transfer and Select inputs. Virtual trees prepare visible rows on demand even when branches expand. Collapsed tree tables start with the visible root rows. Transfer defers search indexing and updates individual checked keys in place. Select can resolve a label in the first dropdown window without indexing every option.
