import { sessionMemory } from "../engine/sessionMemory.js";
import { getResearchCache, saveResearchCache } from "../engine/kumaDb.js";
import { searchGraph, analyzeImpact } from "../engine/kumaGraph.js";
import { scoreMemoryRelevance, getProactiveMemories } from "../engine/kumaMemory.js";
import { computeProjectHash } from "../engine/kumaDriftDetector.js";
import fs from "node:fs";
import path from "node:path";
import { getProjectRoot } from "../utils/pathValidator.js";

type ContextAction = "init" | "research" | "history" | "flow" | "map" | "impact" | "cluster" | "skeleton" | "reuse";

const CONTEXT_ALIASES: Record<string, ContextAction> = {
  "research": "research", "search": "research", "explore": "research", "inspect": "research",
  "flow": "flow", "domain-flow": "flow", "domain_flow": "flow", "flow-cache": "flow",
  "init": "init", "start": "init", "load": "init", "brief": "init", "project": "init",
  "history": "history", "why": "history", "touched": "history", "provenance": "history",
  "map": "map", "repo-map": "map", "repo_map": "map", "workspace": "map", "topology": "map",
  "impact": "impact", "blast-radius": "impact", "blast_radius": "impact", "blast": "impact",
  "cluster": "cluster", "clusters": "cluster", "subsystems": "cluster", "concepts": "cluster", "overview": "cluster",
  "skeleton": "skeleton", "outline": "skeleton", "ast": "skeleton", "signatures": "skeleton", "contract": "skeleton",
  "reuse": "reuse", "find": "reuse", "helper": "reuse", "helpers": "reuse", "duplicate": "reuse", "anti-duplication": "reuse",
};

interface ContextParams {
  action?: ContextAction | string;
  scope?: string;
  target?: string;
  goal?: string;
}

export async function handleContext(params: ContextParams): Promise<string> {
  // Lazy incremental auto-sync: keep knowledge graph fresh with working tree changes
  // Issue #38: dirty-flag design — the pre-edit hook marks files dirty; the sync
  // below patches the map, then dirty flags clear (post-edit incremental update
  // with zero agent choice involved beyond calling any context action).
  let dirtySynced = 0;
  try {
    const { getDirtyFiles, clearDirty } = await import("../engine/cacheFreshness.js");
    // Only pay for a sync when the pre-edit hook actually flagged files.
    const dirty = getDirtyFiles();
    dirtySynced = dirty.length;
    if (dirtySynced > 0) {
      const { syncModifiedFiles } = await import("../engine/kumaCodeScanner.js");
      await syncModifiedFiles(30);
      clearDirty();
    }
  } catch {
    // Non-blocking
  }

  const rawAction = params.action || "init";
  const resolvedAction = CONTEXT_ALIASES[rawAction.toLowerCase()] || rawAction;
  const action = resolvedAction as ContextAction;

  switch (action) {
    case "init": return handleInit(params);
    case "research": return await handleResearch(params, dirtySynced);
    case "history": return await handleHistory(params);
    case "flow": return await handleFlow(params);
    case "map": return await handleMap(params);
    case "impact": return await handleImpact(params);
    case "cluster": return await handleCluster(params);
    case "skeleton": return await handleSkeleton(params);
    case "reuse": return await handleReuse(params);
    default: return `Unknown action "${action}". Use: init, research, history, flow, map, impact, cluster, skeleton, reuse`;
  }
}

async function handleSkeleton(params: ContextParams): Promise<string> {
  const target = params.target || params.scope;
  if (!target) {
    return "Error: target file required. Example: kuma({ action: 'impact', target: 'src/engine/kumaGraph.ts' })";
  }
  sessionMemory.recordToolCall("kuma_context_skeleton", { target });
  const { generateFileSkeleton } = await import("../engine/astSkeletonEngine.js");
  const result = generateFileSkeleton(target);
  if (!result) {
    return `File "${target}" not found or cannot be read. Provide a relative path or filename.`;
  }
  return result.formattedOutput;
}

async function handleReuse(params: ContextParams): Promise<string> {
  const query = params.target || params.scope || params.goal || "";
  if (!query) {
    return "Error: query or intent required. Example: kuma({ action: 'recall', query: 'format date' })";
  }
  sessionMemory.recordToolCall("kuma_context_reuse", { query });
  const { findReusableSymbols } = await import("../engine/codeReuseEngine.js");
  const result = await findReusableSymbols(query, params.scope);
  return result.formattedOutput;
}

async function handleCluster(_params: ContextParams): Promise<string> {
  sessionMemory.recordToolCall("kuma_context_cluster", {});
  const { buildSubsystemClusters } = await import("../engine/domainClusterEngine.js");
  const result = await buildSubsystemClusters();
  return result.formattedOutput;
}

// ============================================================
// INIT — Lean Project Brief
// ============================================================

async function handleInit(_params: ContextParams): Promise<string> {
  sessionMemory.setGoal(_params.goal || "Exploring project");
  sessionMemory.recordToolCall("kuma_context_init", {});

  // Issue #42: backbone auto-trigger — map empty → build import backbone now
  // (seconds), so the first turn never sees an empty map.
  let backboneNote = "";
  try {
    const { ensureBackbone, formatBackbone } = await import("../engine/mapBackbone.js");
    const bb = await ensureBackbone();
    if (bb) backboneNote = `\n${formatBackbone(bb)}\n`;
  } catch {}

  const branch = sessionMemory.getCurrentBranch();
  const branchTag = branch ? ` [git: \`${branch}\`]` : "";
  const lines: string[] = [
    "🧠 **Kuma — Project Brief (lean)**",
    `━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    "",
    `📁 Project: ${getProjectRoot().split("/").pop() || "unknown"}${branchTag}`,
    "",
  ];
  if (backboneNote) lines.push(backboneNote);

  const branchTransition = sessionMemory.getBranchTransition();
  if (branchTransition?.switched) {
    lines.push(`🔀 **Branch switched**: from \`${branchTransition.from}\` to \`${branchTransition.to}\`. Session context updated.`);
    lines.push("");
  }

  try {
    const { getWorkspaceInfo } = await import("../engine/workspaceIntelligence.js");
    const wsInfo = await getWorkspaceInfo();
    if (wsInfo.isWorkspace) {
      lines.push(`📦 **Workspace**: ${wsInfo.packages.length} package(s) detected (${wsInfo.type.toUpperCase()})`);
      lines.push(`   ${wsInfo.packages.slice(0, 5).map(p => `\`${p.name}\``).join(", ")}${wsInfo.packages.length > 5 ? ` +${wsInfo.packages.length - 5} more` : ""}`);
      lines.push("");
    }
  } catch {}

  const goal = _params.goal || (sessionMemory.getSummary().currentGoal as string) || "";

  try {
    const { maybeRunAutoCleanup } = await import("../engine/kumaMaintenance.js");
    const note = await maybeRunAutoCleanup();
    if (note) lines.push(note, "");
  } catch {}

  const focus = detectSessionFocus(goal);
  lines.push("🎯 **Session focus: " + focus + "**");
  lines.push("  " + sessionFocusAdvice(focus));
  lines.push("");

  const summary = sessionMemory.getSummary();
  lines.push("**Session State**");
  lines.push(`  🎯 Goal: ${(summary.currentGoal as string) || "not set"} · 📝 Modified: ${(summary.modifiedFiles as unknown[])?.length || 0} file(s) · 🛠️ ${summary.toolCallCount} calls`);
  lines.push("");

  const memories = getProactiveMemories();
  if (memories) { lines.push("**Relevant Memories**"); lines.push(memories); lines.push(""); }

  try {
    const { getFreshGotchasForFile } = await import("../engine/kumaInject.js");
    const { getDb } = await import("../engine/kumaDb.js");
    const modified = (summary.modifiedFiles as Array<{ filePath: string }> | undefined) || [];
    const seen = new Set<string>();
    const collectedGotchas: Array<{ filePath: string; description: string; severity: string }> = [];

    // 1. Fresh gotchas for recently touched files
    for (const f of modified.slice(0, 4)) {
      if (!f.filePath || seen.has(f.filePath)) continue;
      seen.add(f.filePath);
      const gotchas = await getFreshGotchasForFile(f.filePath, 3);
      for (const g of gotchas) {
        const key = `${g.filePath}::${g.description.substring(0, 30)}`;
        if (!seen.has(key)) {
          seen.add(key);
          collectedGotchas.push({
            filePath: g.filePath,
            description: g.description,
            severity: g.severity,
          });
        }
      }
    }

    // 2. Supplement with top critical/high active gotchas across project
    let totalActiveCount = 0;
    try {
      const db = await getDb();
      const countStmt = db.prepare(`SELECT COUNT(*) as cnt FROM known_gotchas WHERE status IN ('active', 'verified')`);
      if (countStmt.step()) totalActiveCount = (countStmt.getAsObject() as { cnt: number }).cnt || 0;
      countStmt.free();

      if (collectedGotchas.length < 5) {
        const cutoffInit = Math.floor(Date.now() / 1000) - 30 * 86400;
        const stmt = db.prepare(`
          SELECT file_path, description, severity
          FROM known_gotchas
          WHERE status IN ('active', 'verified')
            AND (severity IN ('high','critical') OR updated_at >= ? OR created_at >= ?)
          ORDER BY
            CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
            updated_at DESC
          LIMIT 10
        `);
        stmt.bind([cutoffInit, cutoffInit]);
        while (stmt.step()) {
          const row = stmt.getAsObject() as { file_path: string; description: string; severity: string };
          const key = `${row.file_path}::${row.description.substring(0, 30)}`;
          if (!seen.has(key)) {
            seen.add(key);
            collectedGotchas.push({
              filePath: row.file_path,
              description: row.description,
              severity: row.severity,
            });
          }
          if (collectedGotchas.length >= 5) break;
        }
        stmt.free();
      }
    } catch {}

    // Sort by severity: critical > high > medium > low
    const severityRank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
    collectedGotchas.sort((a, b) => (severityRank[a.severity] ?? 2) - (severityRank[b.severity] ?? 2));

    const budgetedGotchas = collectedGotchas.slice(0, 5);
    if (budgetedGotchas.length > 0) {
      lines.push("**Active Gotchas (fresh & budgeted)**");
      for (const g of budgetedGotchas) {
        const icon = g.severity === "critical" ? "🔴" : g.severity === "high" ? "🟠" : g.severity === "medium" ? "🟡" : "🟢";
        const desc = g.description.length <= 180
          ? g.description
          : g.description.substring(0, 177).replace(/\s+\S*$/, "") + "...";
        lines.push(`  ${icon} [${g.severity}] ${g.filePath} — ${desc}`);
      }
      if (totalActiveCount > budgetedGotchas.length) {
        lines.push(`  ℹ️ +${totalActiveCount - budgetedGotchas.length} more active gotchas in DB (query: kuma({ action: 'remember', kind: 'gotcha' }))`);
      }
      lines.push("");
    }
  } catch {}

  try {
    const { getInjectionStats } = await import("../engine/kumaGotchas.js");
    const stats = getInjectionStats(24);
    if (stats.count > 0) lines.push(`🪄 Shadow memory: ${stats.count} injection(s) · ~${Math.round(stats.savedMs / 60000)} min saved (24h)`);
    lines.push("");
  } catch {}

  try {
    const { formatPathRules } = await import("../engine/kumaPathRules.js");
    const rulesBlock = formatPathRules(goal);
    if (rulesBlock) { lines.push(rulesBlock); lines.push(""); }
  } catch {}

  lines.push("💡 Deeper: kuma({ action: 'recall', target: '<file>' }) · Impact: kuma({ action: 'impact', target: '<file>' }) · Checkpoint: kuma_safety({ action: 'checkpoint', label: '<label>' })");
  return lines.join("\n");
}

function detectSessionFocus(goal: string): "bugfix" | "research" | "feature" | "general" {
  const g = goal.toLowerCase();
  if (/(bug|fix|error|issue|fail|broken|crash|regression|rollback)/.test(g)) return "bugfix";
  if (/(research|investigate|explore|understand|analyze|audit|learn)/.test(g)) return "research";
  if (/(feature|add|implement|build|create|new|support|integrat)/.test(g)) return "feature";
  return "general";
}

function sessionFocusAdvice(focus: string): string {
  switch (focus) {
    case "bugfix": return "Record gotchas immediately on the fix; one decision if the approach changed. Skip arch_flow.";
    case "research": return "research_save findings; record only critical gotchas. Skip arch_flow/feature.";
    case "feature": return "Record arch_flow after tracing + a feature node; gotchas only if you hit a quirk.";
    default: return "Record gotchas & decisions as they happen — skip what isn't worth it.";
  }
}

// ============================================================
// RESEARCH — 5-Step Pipeline
// ============================================================

async function handleResearch(params: ContextParams, dirtySynced = 0): Promise<string> {
  const scope = params.scope || "project";
  const skipHeavy = (params as any).skipHeavy === true;
  let autoSkipHeavy = skipHeavy;
  sessionMemory.setGoal(`Researching: ${scope}`);
  sessionMemory.recordToolCall("kuma_context_research", { scope });
  const lines: string[] = [`🔬 **Research: ${scope}**`, `━━━━━━━━━━━━━━━━━━━━━━━━━━━`, ""];
  // Task budget (proposal: proportionality) — derived from current git diff.
  try {
    const { execSync } = await import("node:child_process");
    const { getProjectRoot } = await import("../utils/pathValidator.js");
    const root = getProjectRoot();
    const stat = execSync("git diff --stat", { cwd: root, encoding: "utf-8" });
    const files = (stat.match(/\d+ files? changed/)?.[0] || "").match(/\d+/)?.[0];
    const ins = stat.match(/(\d+) insertions?/)?.[1];
    const del = stat.match(/(\d+) deletions?/)?.[1];
    const changedFiles = files ? parseInt(files, 10) : 0;
    const changedLines = (ins ? parseInt(ins, 10) : 0) + (del ? parseInt(del, 10) : 0);
    const { getTokenBudget } = await import("../engine/taskBudget.js");
    const budget = getTokenBudget({ changedFiles, changedLines });
    autoSkipHeavy = (skipHeavy || budget === "trivial") && (params as any).force !== true;
    lines.push(`📊 **Task budget**: ${budget} (changed: ${changedFiles} file(s), ${changedLines} line(s))`);
    if (autoSkipHeavy) lines.push("⚡ Trivial task — heavy steps (impact/decision) skipped for token efficiency.");
    lines.push("");
  } catch {}
  if (dirtySynced > 0) {
    lines.push(`🗺️ Map patched post-edit: ${dirtySynced} dirty file(s) synced before this research (no rebuild asked).`);
    lines.push("");
  }

  lines.push("**Step 1/5: Loading Research Cache**");
  const cached = await getResearchCache(scope);
  let record: Record<string, unknown> | null = null;
  if (cached) { try { record = JSON.parse(cached); } catch {} }
  if (record) {
    const ageSeconds = Math.floor((Date.now() - (record.validatedAt ? new Date(record.validatedAt as string).getTime() : 0)) / 1000);
    const ageStr = ageSeconds > 86400 ? `${Math.floor(ageSeconds / 86400)}d` : ageSeconds > 3600 ? `${Math.floor(ageSeconds / 3600)}h` : `${Math.floor(ageSeconds / 60)}m`;
    lines.push(`  ✅ Found cached research (${ageStr} old)`);
    // Issue #38 — decay contract: TTL 7d, consumers see freshness.
    try {
      const { isStale, RESEARCH_TTL_MS } = await import("../engine/cacheFreshness.js");
      const validatedMs = record.validatedAt ? new Date(record.validatedAt as string).getTime() : 0;
      if (isStale(validatedMs, RESEARCH_TTL_MS)) {
        lines.push(`  ⏳ **STALE**: older than TTL 7d — re-researching fresh below`);
        record = null;
      } else {
        lines.push(`  ✅ Fresh (TTL 7d)`);
      }
    } catch {}
    if (ageSeconds > 86400 && record) lines.push(`  ${ageSeconds > 604800 ? "🔴" : "🟡"} **Staleness:** Cache is ${ageStr} old — may be stale`);
  } else lines.push("  ⏳ No cached research — starting fresh");
  lines.push("");

  lines.push("**Step 2/5: Staleness Check**");
  if (record?.contentHash) {
    try {
      const currentHash = computeProjectHash(scope);
      if (currentHash === record.contentHash) lines.push("  ✅ Content still fresh — no changes detected");
      else { lines.push("  ⚠️ Content changed since cache — will update"); record = null; }
    } catch { lines.push("  ⚠️ Could not verify staleness — will re-research"); record = null; }
  } else lines.push("  ⏳ No content hash available — will research fresh");
  lines.push("");

  lines.push("**Step 3/5: Graph Query + Code Scan**");
  // Issue #42 precision on demand: file-like scope with no symbol coverage
  // gets force-scanned once before the graph query runs.
  try {
    if (params.scope && (params.scope.includes("/") || params.scope.includes("."))) {
      const { ensureMapped } = await import("../engine/mapBackbone.js");
      const { filled } = await ensureMapped([params.scope]);
      if (filled > 0) lines.push(`  🗺️ Precision tier filled on demand: ${filled} file(s) indexed (no user action needed)`);
    }
  } catch {}
  // Scan codebase first so the graph is populated before querying (proposal: research/graph should return relevant nodes).
  try {
    const { scanCodebase } = await import("../engine/kumaCodeScanner.js");
    const scanResult = await scanCodebase({ scope, maxFiles: 100 });
    if (scanResult.nodeCount > 0 || scanResult.edgeCount > 0) lines.push(`  🔬 Auto-scanned ${scanResult.filesScanned} files → ${scanResult.nodeCount} nodes, ${scanResult.edgeCount} edges`);
  } catch {}
  try {
    const graphResult = await searchGraph(scope, 15);
    const graphLines = graphResult.split("\n");
    const countMatch = graphResult.match(/Graph Search — (\d+) result/);
    const nodeCount = countMatch ? parseInt(countMatch[1], 10) : graphLines.filter(l => l.includes("**")).length;
    if (graphLines.length > 1 && !graphResult.includes("No results")) {
      lines.push(`  📊 ${nodeCount} relevant node(s) found`);
      for (const l of graphLines.slice(0, 8)) { if (l.includes("**")) lines.push(`  ${l}`); }
    } else {
      lines.push("  ⏳ No graph data — searching codebase...");
      try {
        const fg = (await import("fast-glob")).default;
        const root = getProjectRoot();
        const ignorePatterns = ["**/node_modules/**", "**/.git/**", "**/dist/**", "**/build/**", "**/.kuma/**"];
        const files = await fg([`**/*${scope}*`], { cwd: root, ignore: ignorePatterns, onlyFiles: true, deep: 6 });
        if (files.length > 0) {
          lines.push(`  📁 Found ${files.length} file(s) in codebase matching "${scope}":`);
          for (const f of files.slice(0, 8)) lines.push(`    📄 ${f}`);
          if (files.length > 8) lines.push(`    ... and ${files.length - 8} more`);
        } else lines.push("  ⏳ No codebase matches — build graph by using more tools");
      } catch { lines.push("  ⏳ No graph data yet — build by using more tools"); }
    }
  } catch { lines.push("  ⚠️ Graph query failed"); }
  lines.push("");

  if (!autoSkipHeavy) {
    lines.push("**Step 4/5: Impact Analysis (Blast Radius)**");
    try {
      const impact = await analyzeImpact(scope);
    lines.push(`  📊 ${impact.references} reference(s) across ${impact.files} file(s)`);
    if (impact.packageName) lines.push(`  📦 Package: \`${impact.packageName}\``);
    if (impact.downstreamPackages && impact.downstreamPackages.length > 0) {
      lines.push(`  🌐 Downstream consumers (${impact.downstreamPackages.length}): ${impact.downstreamPackages.slice(0, 4).join(", ")}`);
    }
    lines.push(`  🧪 ${impact.testFiles} test file(s) related`);
    lines.push(`  ⚠️ Risk: ${impact.risk.toUpperCase()}`);
    if (impact.riskFlags && impact.riskFlags.length > 0) {
      for (const rf of impact.riskFlags) lines.push(`     • ${rf}`);
    }
    if (impact.entryPoints && impact.entryPoints.length > 0) lines.push(`  🎯 Entry: ${impact.entryPoints.slice(0, 3).join(", ")}`);
    } catch { lines.push("  ⚠️ Impact analysis unavailable"); }
    lines.push("");
  }
  if (!autoSkipHeavy) {
    lines.push("**Step 5/5: Decision & Context Lookup**");
    try {
      const memories = scoreMemoryRelevance(scope, 3);
    if (memories.length > 0) { lines.push("  📝 Relevant decisions/memories:"); for (const m of memories) lines.push(`    • ${m.topic} (${m.score}% match)`); }
    else lines.push("  ✅ No previous decisions found for this scope");
    } catch { lines.push("  ⚠️ Memory lookup failed"); }
    lines.push("");
  }

  try {
    const { formatPathRules } = await import("../engine/kumaPathRules.js");
    const rulesBlock = formatPathRules(scope);
    if (rulesBlock) { lines.push(rulesBlock); lines.push(""); }
  } catch {}

  const newRecord = { scope, confidence: (record?.confidence as number) || 0.7, entryPoints: [], flow: [], dependencies: [], tests: [], riskAreas: [], decisions: [], contentHash: computeProjectHash(scope), validatedAt: new Date().toISOString() };
  await saveResearchCache(scope, JSON.stringify(newRecord), newRecord.contentHash, newRecord.confidence);
  lines.push("📝 Research saved to cache. Call kuma({ action: 'remember', kind: 'research' }) to save custom notes.");
  return lines.join("\n");
}

// ============================================================
// HISTORY — Why is this file written this way
// ============================================================

async function handleHistory(params: ContextParams): Promise<string> {
  const target = params.target || params.scope;
  sessionMemory.recordToolCall("kuma_context_history", { target });
  if (!target) return "ℹ️ **kuma({ action: 'recall' })** — requires a `target` (file path).\n\n  kuma({ action: 'recall', target: 'src/services/auth.ts' })\n\nAnswers: *why is this file written this way?* — who changed it, when, why, active gotchas (fresh), and relevant decisions.";
  const lines: string[] = [`🕰️ **File History: ${target}**`, `━━━━━━━━━━━━━━━━━━━━━━━━━━━`, ""];
  try {
    const { getFileTrace, formatFileTrace, getFreshGotchasForFile, getDecisionsForFile } = await import("../engine/kumaInject.js");
    const trace = await getFileTrace(target, 8);
    const traceFormatted = formatFileTrace(trace, target);

    if (traceFormatted) {
      lines.push(traceFormatted);
    } else {
      // Git commit history fallback
      try {
        const { execSync } = await import("node:child_process");
        const { getProjectRoot } = await import("../utils/pathValidator.js");
        const root = getProjectRoot();
        const gitHistory = execSync(
          `git log -n 5 --pretty=format:"  • %h (%ad) %s" --date=short -- "${target}"`,
          { cwd: root, encoding: "utf-8", timeout: 3000, stdio: ["pipe", "pipe", "pipe"] }
        ).trim();
        if (gitHistory) {
          lines.push(`🕰️ **Git Commit History (latest):**\n${gitHistory}`);
        } else {
          lines.push("  (no changes recorded for this file yet)");
        }
      } catch {
        lines.push("  (no changes recorded for this file yet)");
      }
    }
    lines.push("");

    const gotchas = await getFreshGotchasForFile(target, 5, true);
    if (gotchas.length > 0) {
      lines.push("⚠️ **Active gotchas:**");
      for (const g of gotchas) {
        const icon = g.severity === "critical" ? "🔴" : g.severity === "high" ? "🟠" : g.severity === "medium" ? "🟡" : "🟢";
        lines.push(`  ${icon} [${g.severity}] ${g.description}`);
        if ((g as { triggerCommand?: string }).triggerCommand) lines.push(`     ⌨️ when running: \`${(g as { triggerCommand?: string }).triggerCommand}\``);
        if (g.workaround) {
          const work = g.workaround.length <= 180
            ? g.workaround
            : g.workaround.substring(0, 177).replace(/\s+\S*$/, "") + "...";
          lines.push(`     💡 ${work}`);
        }
      }
      lines.push("");
    }

    try {
      const { getDb } = await import("../engine/kumaDb.js");
      const db = await getDb();
      const base = path.basename(target);
      const stmt = db.prepare(`
        SELECT description, last_verified_at FROM known_gotchas
        WHERE status = 'resolved' AND (file_path LIKE ? OR file_path LIKE ?)
        ORDER BY last_verified_at DESC LIMIT 5
      `);
      stmt.bind([`%${base}%`, `%${target}%`]);
      const resolved: Array<{ description: string; last_verified_at: number | null }> = [];
      while (stmt.step()) resolved.push(stmt.getAsObject() as any);
      stmt.free();

      // Markdown fallback for resolved gotchas
      if (resolved.length === 0) {
        try {
          const { getProjectRoot } = await import("../utils/pathValidator.js");
          const mdPath = path.join(getProjectRoot(), ".kuma", "KNOWN_GOTCHAS.md");
          if (fs.existsSync(mdPath)) {
            const mdContent = fs.readFileSync(mdPath, "utf-8");
            const sections = mdContent.split(/^###\s+/m);
            for (const sec of sections) {
              const secLower = sec.toLowerCase();
              if ((secLower.includes(base.toLowerCase()) || secLower.includes(target.toLowerCase())) && secLower.includes("status**: resolved")) {
                const descLine = sec.split("\n")[0].trim();
                resolved.push({ description: descLine, last_verified_at: null });
              }
            }
          }
        } catch {}
      }

      if (resolved.length > 0) {
        lines.push("✅ **Resolved gotchas** (fixed):");
        for (const r of resolved) {
          const rdesc = r.description.length <= 140
            ? r.description
            : r.description.substring(0, 137).replace(/\s+\S*$/, "") + "...";
          lines.push(`  ✅ ${rdesc}`);
        }
        lines.push("");
      }
    } catch {}

    const decisions = await getDecisionsForFile(target, 3);
    if (decisions.length > 0) {
      lines.push("📌 **Relevant decisions:**");
      for (const d of decisions) lines.push(`  ${d}`);
      lines.push("");
    }
  } catch {}
  lines.push("💡 This content is injected automatically before edits via the Claude Code PreToolUse hook (`kuma hook pre-edit`).");
  return lines.join("\n");
}

// ============================================================
// FLOW — Read a recorded domain flow
// ============================================================

async function handleFlow(params: ContextParams): Promise<string> {
  const domain = params.target || params.scope;
  sessionMemory.recordToolCall("kuma_context_flow", { domain });
  if (!domain) return "ℹ️ **kuma({ action: 'recall' })** — requires a `target` (domain name).\n\n  kuma({ action: 'recall', target: 'WhatsApp Omnichannel' })\n\nServes the domain flow from cache, re-deriving it from imports when stale (F13).";
  const { getFreshDomainFlow } = await import("../engine/kumaFlowCache.js");
  return await getFreshDomainFlow(domain);
}

// ============================================================
// MAP — Workspace / Repository topology map
// ============================================================

async function handleMap(_params: ContextParams): Promise<string> {
  sessionMemory.recordToolCall("kuma_context_map", {});
  const { getWorkspaceInfo, formatWorkspaceMap } = await import("../engine/workspaceIntelligence.js");
  const wsInfo = await getWorkspaceInfo();
  const base = formatWorkspaceMap(wsInfo);
  // Augment with graph index stats so the map is more useful than ls/glob.
  let extra = "";
  try {
    const { getDb } = await import("../engine/kumaDb.js");
    const db = await getDb();
    const nodeRow = db.exec("SELECT COUNT(*) FROM nodes");
    const edgeRow = db.exec("SELECT COUNT(*) FROM edges");
    const nodes = nodeRow?.[0]?.values?.[0]?.[0] ?? 0;
    const edges = edgeRow?.[0]?.values?.[0]?.[0] ?? 0;
    if (nodes > 0) {
      extra += `\n\n🗺️ **Graph index**: ${nodes} node(s), ${edges} edge(s).`;
    }
    // Top connected files
    try {
      const stmt = db.prepare(`SELECT file_path, COUNT(*) as c FROM edges GROUP BY file_path ORDER BY c DESC LIMIT 5`);
      const top: string[] = [];
      while (stmt.step()) {
        const r = stmt.getAsObject() as { file_path: string; c: number };
        if (r.file_path) top.push(`${r.file_path} (${r.c})`);
      }
      stmt.free();
      if (top.length > 0) extra += `\n🔗 **Top connected**: ${top.join(", ")}.`;
    } catch {}
    // Symbol-level top (functions/classes with most connections)
    try {
      const stmt = db.prepare(`SELECT n.name, n.file_path, COUNT(e.target_id) as c FROM nodes n LEFT JOIN edges e ON e.target_id = n.id WHERE n.type IN ('function','class') GROUP BY n.id ORDER BY c DESC LIMIT 5`);
      const syms: string[] = [];
      while (stmt.step()) {
        const r = stmt.getAsObject() as { name: string; file_path: string; c: number };
        if (r.name) syms.push(`${r.name}${r.file_path ? ` (${r.file_path})` : ""}`);
      }
      stmt.free();
      if (syms.length > 0) extra += `\n⚡ **Top symbols**: ${syms.join(", ")}.`;
    } catch {}
  } catch {}
  // Pre-computed briefs: refresh alongside the map (zero LLM, bounded).
  try {
    const { refreshPackageBriefs } = await import("../engine/packageBriefs.js");
    const { count } = await refreshPackageBriefs();
    if (count > 0) {
      extra += `\n📚 **Pre-computed briefs**: ${count} package brief(s) refreshed in \`.kuma/briefs/\`.`;
    }
  } catch {}
  return base + extra;
}

// ============================================================
// IMPACT — Blast radius & downstream impact analysis
// ============================================================

async function handleImpact(params: ContextParams): Promise<string> {
  const target = params.target || params.scope || "project";
  sessionMemory.recordToolCall("kuma_context_impact", { target });
  const { analyzeImpact, formatImpact } = await import("../engine/kumaGraph.js");
  const impact = await analyzeImpact(target);
  return formatImpact(impact);
}

