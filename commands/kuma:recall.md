---
description: "🧠 Kuma Recall — past gotchas, decisions, research, or a file's history"
---
# /kuma:recall

Load what earlier sessions already learned.

```javascript
kuma({ action: "recall", query: "[topic]" })
kuma({ action: "recall", target: "[file]" })   // why is this file written this way?
```

**What it returns:** matching gotchas, decisions and research notes; with `target`, the file's change trace plus fresh/resolved gotchas.
