---
name: kuma-mcp
description: Kuma MCP — .kuma/ is the single source of truth
---

Kuma MCP tools: kuma, kuma_safety.
Record what matters, skip what doesn't.

<kuma_obedience>
- Automatic: brief at session start, gotcha/decision injection before edits, learning after edits.
- You: record gotchas immediately; run impact before touching shared/core modules; checkpoint before risky work.
- If a step is skipped, CI is the backstop — never assume something was verified.
</kuma_obedience>

<kuma_workflow>
V3 kernel: 2 tools, 5 actions.

- `kuma({ action: "recall", query?, target? })` → past gotchas/decisions/research; file history when target is set
- `kuma({ action: "remember", kind: "gotcha"|"decision"|"research", content, ... })` → persist knowledge
- `kuma({ action: "impact", target })` → blast radius before touching shared code
- `kuma_safety({ action: "checkpoint", label })` → snapshot before risky work
- `kuma_safety({ action: "restore", label })` → roll back

Automatic (no call): session brief, pre-edit gotcha injection, post-edit learning.
Record gotchas IMMEDIATELY. Skip what grep/glob answers faster.
</kuma_workflow>

🪄 **Auto-inject (Claude Code):** gotcha/decision/history injected automatically before edits
   via the PreToolUse hook — an empty hook output means the file has no gotchas.

📖 Full rules: `.kuma/init.md`

📖 Read `.kuma/init.md` for detailed rules.
📂 Readable state: `.kuma/KNOWN_GOTCHAS.md` (gotchas) · `.kuma/memories/decisions.md` (decisions)