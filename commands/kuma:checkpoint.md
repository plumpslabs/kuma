---
description: "📸 Kuma Checkpoint — snapshot before risky work"
---
# /kuma:checkpoint

Take a labeled snapshot of current files and knowledge graph.
Old snapshots are pruned automatically (default: keep 10).

```javascript
kuma_safety({ action: "checkpoint", label: "[pre-refactor-feature-x]" })
```
