---
description: "💾 Kuma Remember — persist a gotcha, decision or research note"
---
# /kuma:remember

Record only what a future session cannot cheaply rediscover.

```javascript
kuma({ action: "remember", kind: "gotcha", target: "[file]", content: "[what went wrong]", severity: "high" })
kuma({ action: "remember", kind: "decision", title: "[...]", rationale: "[why this option won]" })
kuma({ action: "remember", kind: "research", scope: "[area]", content: "[findings]" })
```

Mark a gotcha fixed with `status: "resolved"`.
