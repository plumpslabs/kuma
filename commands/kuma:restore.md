---
description: "⏪ Kuma Restore — roll back to a labeled checkpoint"
---
# /kuma:restore

Restore files and knowledge graph from a labeled snapshot.

```javascript
kuma_safety({ action: "restore", label: "[pre-refactor-feature-x]" })
```

If the label is missing, Kuma lists the available labels.
