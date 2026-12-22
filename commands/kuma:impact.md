---
description: "💥 Kuma Impact — blast radius before touching shared code"
---
# /kuma:impact

Trace consumers, affected tests and risk before modifying a file or package.

```javascript
kuma({ action: "impact", target: "[file or package]" })
```

**Returns:** direct and transitive consumers, affected tests, risk level and a recommended scoped test command. Kuma does not run the tests.
