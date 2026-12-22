# Kuma Guide

Kuma is **pre-edit safety memory** for AI coding agents. It records what matters (gotchas, decisions, research) and injects that knowledge back right before an agent edits a file, so every session starts smarter than the last.

## Getting started

### Installation

**1. Universal 1-liner (recommended)**

```bash
curl -fsSL https://raw.githubusercontent.com/plumpslabs/kuma/main/install.sh | bash
```

**2. Native plugin / marketplace**

```bash
# Claude Code
/plugin marketplace add plumpslabs/kuma
/plugin install kuma@plumpslabs-kuma

# Antigravity CLI
agy plugin add https://github.com/plumpslabs/kuma
```

**3. Via npx**

```bash
npx @plumpslabs/kuma init --all
npx @plumpslabs/kuma init --opencode --codex --claude
```

Full provider matrix: [INSTALL.md](../INSTALL.md).

### Add to an MCP client

```json
{
  "mcpServers": {
    "kuma": { "command": "npx", "args": ["-y", "@plumpslabs/kuma"] }
  }
}
```

---

## The kernel

Two tools, five actions. Rules live in `.kuma/init.md` (generated).

| Tool | Action | Use |
|------|--------|-----|
| `kuma` | `recall` | Look up past gotchas/decisions/research; `target` for file history |
| `kuma` | `remember` | Record `kind: gotcha \| decision \| research` |
| `kuma` | `impact` | Blast radius, affected tests, risk |
| `kuma_safety` | `checkpoint` | Snapshot before risky work |
| `kuma_safety` | `restore` | Roll back to a label |

In clients that namespace by server name (OpenCode), the tools appear as `kuma_kuma` and `kuma_kuma_safety`.

### Recall

```js
kuma({ action: "recall", query: "auth token refresh" })
kuma({ action: "recall", target: "src/auth.ts" })   // why is this file like this?
```

### Remember

```js
// Gotcha: record IMMEDIATELY when a bug or quirk is found
kuma({ action: "remember", kind: "gotcha", target: "src/auth.ts",
       content: "JWT decode expects req.user — missing middleware causes silent 500",
       severity: "high" })

// Decision: when choosing between options
kuma({ action: "remember", kind: "decision",
       title: "Use JWT for password reset tokens",
       context: "Need stateless tokens that expire in 15 minutes",
       rationale: "No session store needed, mobile-compatible",
       outcome: "Implemented JwtPasswordResetService" })

// Research: after exploring an area
kuma({ action: "remember", kind: "research", scope: "auth", content: "login → validate → lookup" })
```

Record gotchas and decisions immediately. Skip what grep/glob answers faster (functions, imports, types).

### Impact

```js
kuma({ action: "impact", target: "src/engine/kumaGraph.ts" })
```

Returns consumers, affected tests, risk level and a recommended test command. Kuma does not run the tests.

### Checkpoint / restore

```js
kuma_safety({ action: "checkpoint", label: "pre-refactor-auth" })
kuma_safety({ action: "restore", label: "pre-refactor-auth" })
```

Old snapshots are pruned automatically (keep 10 by default).

---

## Automatic behavior

No call needed:

- **Session start** — brief with project, branch, active gotchas and cached package brief.
- **Before edit** — gotchas, decisions and history for the touched file; loop capture; auto-checkpoint on risky paths.
- **Before shell** — gotchas matching the command.
- **Before compaction** — survival set (goal, critical gotchas, dirty files).
- **After commit** — incremental map sync, brief refresh, dirty flags cleared.

Hooks are wired for Claude Code, Cursor, Windsurf, Copilot, Codex and OpenCode. Other agents get prompt-level instructions from `kuma init`.

---

## What Kuma stores (`.kuma/`)

| File | Contents |
|------|----------|
| `init.md` | Behavioral rules |
| `KNOWN_GOTCHAS.md` | Human-readable gotcha layer |
| `ARCHITECTURE_FLOW.md` | Recorded flows |
| `memories/decisions.md` | Decision log (ADR-style) |
| `kuma.db` | SQLite knowledge graph + research cache |
| `memory.json` | Session memory |
| `checkpoints/` | Bounded snapshots |

`.kuma/` is per project and should be gitignored.

---

## Matcha pairing

Kuma pairs with [Matcha](https://github.com/plumpslabs/matcha) but works standalone: Matcha adds the planning gate and review discipline, Kuma supplies memory and the gotcha layer.
