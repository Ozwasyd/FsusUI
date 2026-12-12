---
"@ozwasyd/fsusui": patch
---

Reduce initial rendering work for large Tree, Table, Transfer and Select inputs. Collapsed virtual trees and tree tables prepare the visible rows first. Transfer defers search indexing and updates individual checked keys in place. Select can resolve a label in the first dropdown window without indexing every option.
