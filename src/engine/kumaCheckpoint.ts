// ============================================================
// KUMA CHECKPOINT — Atomic Sandbox Checkpoint & Rollback (Issue #29)
// ============================================================
// Enables safe experimental refactoring by capturing atomic
// snapshots before high-risk edits and restoring on failure.
//
// Features:
//   1. checkpoint(label) — snapshots files + DB state
//   2. rollback(label) — instantly restores from snapshot
//   3. list — shows all checkpoints
//   4. GC — prune old checkpoints
// ============================================================

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { getDb, resetDbInstance } from "./kumaDb.js";
import { getProjectRoot } from "../utils/pathValidator.js";
import { sessionMemory } from "./sessionMemory.js";

const CHECKPOINT_DIR = ".kuma/checkpoints";
const BLOB_DIR = ".blobs";

interface CheckpointManifest {
  label: string;
  timestamp: number;
  gitHead?: string;
  isGitClean?: boolean;
  files: Array<{ path: string; hash: string }>;
  dbSnapshot: boolean;
  description?: string;
}

// ============================================================
// CREATE CHECKPOINT
// ============================================================

export async function createCheckpoint(
  label: string,
  description?: string,
): Promise<string> {
  try {
    const root = getProjectRoot();
    const cpDir = path.join(root, CHECKPOINT_DIR, sanitizeLabel(label));
    if (fs.existsSync(cpDir)) {
      return `⚠️ Checkpoint "${label}" already exists. Use a different label or remove it first.`;
    }
    fs.mkdirSync(cpDir, { recursive: true });

    // Record git ref and clean tree status
    let gitHead: string | undefined;
    let isGitClean = false;
    try {
      const { execSync } = await import("node:child_process");
      gitHead = execSync("git rev-parse HEAD", {
        cwd: root,
        encoding: "utf-8",
        timeout: 3000,
        stdio: ["pipe", "pipe", "pipe"],
      }).trim();
      const statusOut = execSync("git status --porcelain", {
        cwd: root,
        encoding: "utf-8",
        timeout: 3000,
        stdio: ["pipe", "pipe", "pipe"],
      }).trim();
      isGitClean = statusOut.length === 0;
    } catch {}

    // 1. Snapshot tracked files from git status + sessionMemory + change_log
    const candidatePaths = new Set<string>();

    // A. Git status porcelain (staged, unstaged, untracked)
    try {
      const { execSync } = await import("node:child_process");
      const gitOut = execSync("git status --porcelain", {
        cwd: root,
        encoding: "utf-8",
        timeout: 4000,
        stdio: ["pipe", "pipe", "pipe"],
      }).trim();
      if (gitOut) {
        for (const line of gitOut.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const rawPath = trimmed.slice(2).trim();
          const cleanPath = rawPath.replace(/^["']|["']$/g, "").split(" -> ").pop()!;
          if (cleanPath.startsWith(".kuma/") || cleanPath.startsWith(".git/")) continue;
          candidatePaths.add(cleanPath);
        }
      }
    } catch {}

    // B. sessionMemory modified files
    try {
      for (const m of sessionMemory.getModifiedFiles()) {
        if (!m.filePath.startsWith(".kuma/") && !m.filePath.startsWith(".git/")) {
          candidatePaths.add(m.filePath);
        }
      }
    } catch {}

    // C. change_log in DB
    try {
      const db = await getDb();
      const filesStmt = db.prepare(
        "SELECT DISTINCT file_path FROM change_log ORDER BY id DESC LIMIT 100",
      );
      while (filesStmt.step()) {
        const row = filesStmt.getAsObject() as Record<string, unknown>;
        const fp = row.file_path as string;
        if (fp && !fp.startsWith(".kuma/") && !fp.startsWith(".git/")) {
          candidatePaths.add(fp);
        }
      }
      filesStmt.free();
    } catch {}

    const files: Array<{ path: string; hash: string }> = [];
    for (const fp of candidatePaths) {
      const fullPath = path.resolve(root, fp);
      try {
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          const content = fs.readFileSync(fullPath, "utf-8");
          const hash = simpleHash(content);
          // Save file copy to checkpoint dir with .kuma-snap suffix to avoid module name collisions.
          // Content is stored once in .blobs and hardlinked, so N snapshots of the
          // same file cost one copy on disk.
          const snapFile = path.join(cpDir, "files", `${fp}.kuma-snap`);
          linkOrCopyBlob(root, content, snapFile);
          files.push({ path: fp, hash });
        }
      } catch {}
    }

    // 2. Snapshot DB state
    // Compress the DB snapshot: SQLite pages are highly redundant, and the
    // gzip blob is content-addressed, so unchanged DBs dedupe across labels.
    const db = await getDb();
    const dbData = Buffer.from(db.export());
    linkOrCopyBlob(root, gzipSync(dbData), path.join(cpDir, "kuma.db.gz"));

    // 3. Write manifest
    const manifest: CheckpointManifest = {
      label,
      timestamp: Date.now(),
      gitHead,
      isGitClean,
      files,
      dbSnapshot: true,
      description,
    };
    fs.writeFileSync(
      path.join(cpDir, "manifest.json"),
      JSON.stringify(manifest, null, 2),
      "utf-8",
    );

    sessionMemory.recordToolCall("kuma_checkpoint_create", {
      label,
      filesCount: files.length,
      gitHead,
    });

    const fileNotice = files.length > 0
      ? `📦 **${files.length} file(s)** snapshotted`
      : (gitHead ? `📦 **Git commit snapshotted** (\`${gitHead.substring(0, 8)}\` — clean tree)` : `📦 **0 file(s)** snapshotted`);

    // Bounded disk: checkpoints are full snapshots, so keep the most
    // recent few and drop the rest (this used to grow without limit).
    const pruned = pruneCheckpoints(Number(process.env.KUMA_CHECKPOINT_KEEP) || 5);

    return [
      `✅ **Checkpoint Created**: "${label}"`,
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      ``,
      fileNotice,
      `🗄️  **Database** snapshotted`,
      `📍 ${cpDir}`,
      `🧹 ${pruned}`,
      ``,
      `💡 To restore: kuma_safety({ action: 'restore', label: '${label}' })`,
      description ? `📝 ${description}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  } catch (err) {
    return `❌ Checkpoint failed: ${err}`;
  }
}

// ============================================================
// ROLLBACK TO CHECKPOINT
// ============================================================

export async function rollbackToCheckpoint(label: string): Promise<string> {
  try {
    const root = getProjectRoot();
    const cpDir = path.join(root, CHECKPOINT_DIR, sanitizeLabel(label));
    const manifestPath = path.join(cpDir, "manifest.json");

    if (!fs.existsSync(manifestPath)) {
      return `❌ Checkpoint "${label}" not found. Available checkpoints:\n\n${listCheckpoints()}`;
    }

    const manifest: CheckpointManifest = JSON.parse(
      fs.readFileSync(manifestPath, "utf-8"),
    );

    // 1. Restore files
    let restored = 0;
    let failed = 0;
    for (const f of manifest.files) {
      const snapPath = path.join(cpDir, "files", `${f.path}.kuma-snap`);
      const legacyPath = path.join(cpDir, "files", f.path);
      const sourcePath = fs.existsSync(snapPath) ? snapPath : legacyPath;
      if (fs.existsSync(sourcePath)) {
        try {
          const content = fs.readFileSync(sourcePath, "utf-8");
          const targetPath = path.resolve(root, f.path);
          const targetDir = path.dirname(targetPath);
          if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
          fs.writeFileSync(targetPath, content, "utf-8");
          restored++;
        } catch {
          failed++;
        }
      }
    }

    // Git ref fallback for clean tree checkpoints (revert uncommitted changes to snapshot gitHead)
    if (manifest.files.length === 0 && manifest.gitHead) {
      try {
        const { execSync } = await import("node:child_process");
        execSync(`git checkout ${manifest.gitHead} -- .`, {
          cwd: root,
          encoding: "utf-8",
          timeout: 8000,
          stdio: ["pipe", "pipe", "pipe"],
        });
        restored++;
      } catch {
        failed++;
      }
    }

  // 2. Restore DB state (gzip blob first, then legacy raw snapshot)
    const dbGzPath = path.join(cpDir, "kuma.db.gz");
    const dbSnapshotPath = path.join(cpDir, "kuma.db");
    if (fs.existsSync(dbGzPath) || fs.existsSync(dbSnapshotPath)) {
      // 🔴 CRITICAL: Write snapshot to disk and invalidate in-memory dbInstance
      const dbPath = path.join(root, ".kuma", "kuma.db");
      const snapshotData = fs.existsSync(dbGzPath)
        ? gunzipSync(fs.readFileSync(dbGzPath))
        : fs.readFileSync(dbSnapshotPath);
      fs.writeFileSync(dbPath, snapshotData);
      // Reset in-memory dbInstance so next getDb() reloads from disk
      resetDbInstance();
    }

    sessionMemory.recordToolCall("kuma_checkpoint_rollback", {
      label,
      restored,
      failed,
    });

    return [
      `🔄 **Rollback Complete**: "${label}"`,
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
      ``,
      `✅ Restored **${restored} file(s)**`,
      failed > 0 ? `⚠️ ${failed} file(s) failed to restore` : "",
      `🗄️  Database restored to checkpoint state`,
      ``,
      `💡 You may need to restart your language server for full effect.`,
    ]
      .filter(Boolean)
      .join("\n");
  } catch (err) {
    return `❌ Rollback failed: ${err}`;
  }
}

// ============================================================
// LIST CHECKPOINTS
// ============================================================

export function listCheckpoints(): string {
  try {
    const root = getProjectRoot();
    const cpDir = path.join(root, CHECKPOINT_DIR);
    if (!fs.existsSync(cpDir)) {
      return "📭 No checkpoints found. Use kuma_safety({ action: 'checkpoint', label: 'pre-feature-x' }) to create one.";
    }

    const entries = fs.readdirSync(cpDir);
    const checkpoints: Array<{ label: string; manifest: CheckpointManifest }> = [];

    for (const entry of entries) {
      const manifestPath = path.join(cpDir, entry, "manifest.json");
      if (fs.existsSync(manifestPath)) {
        try {
          const manifest: CheckpointManifest = JSON.parse(
            fs.readFileSync(manifestPath, "utf-8"),
          );
          checkpoints.push({ label: entry, manifest });
        } catch { /* skip corrupted */ }
      }
    }

    if (checkpoints.length === 0) {
      return "📭 No valid checkpoints found.";
    }

    const lines: string[] = [
      "📦 **Checkpoints**",
      "━━━━━━━━━━━━━━━━━━━━━━━",
      "",
    ];

    for (const cp of checkpoints) {
      const time = new Date(cp.manifest.timestamp).toLocaleString();
      lines.push(`  📌 **${cp.manifest.label}**`);
      lines.push(`     🕐 ${time} | 📁 ${cp.manifest.files.length} files | 💾 ${cp.manifest.dbSnapshot ? "DB included" : "no DB"}`);
      if (cp.manifest.description) {
        lines.push(`     📝 ${cp.manifest.description}`);
      }
      lines.push("");
    }

    return lines.join("\n");
  } catch (err) {
    return `Error: ${err}`;
  }
}

// ============================================================
// PRUNE OLD CHECKPOINTS
// ============================================================

export function pruneCheckpoints(keep: number = 5): string {
  try {
    const root = getProjectRoot();
    const cpDir = path.join(root, CHECKPOINT_DIR);
    if (!fs.existsSync(cpDir)) return "📭 No checkpoints to prune.";

    const entries = fs.readdirSync(cpDir)
      .filter(e => e !== BLOB_DIR)
      .map(e => ({ name: e, time: fs.statSync(path.join(cpDir, e)).mtimeMs }))
      .sort((a, b) => b.time - a.time);

    let removed = 0;
    for (let i = keep; i < entries.length; i++) {
      fs.rmSync(path.join(cpDir, entries[i].name), { recursive: true, force: true });
      removed++;
    }

    // Blob GC: a blob is live while at least one checkpoint hardlinks it.
    let blobsFreed = 0;
    try {
      const blobDir = path.join(cpDir, BLOB_DIR);
      if (fs.existsSync(blobDir)) {
        for (const blob of fs.readdirSync(blobDir)) {
          const blobPath = path.join(blobDir, blob);
          if (fs.statSync(blobPath).nlink <= 1) {
            fs.rmSync(blobPath, { force: true });
            blobsFreed++;
          }
        }
      }
    } catch { /* non-critical */ }

    const detail = blobsFreed > 0 ? ` Freed ${blobsFreed} unreferenced blob(s).` : "";
    return removed > 0
      ? `🧹 Pruned **${removed} old checkpoint(s)**. Kept ${Math.min(keep, entries.length)} most recent.${detail}`
      : `✅ No checkpoints needed pruning.${detail}`;
  } catch (err) {
    return `Error: ${err}`;
  }
}

// ============================================================
// HELPERS
// ============================================================

function sanitizeLabel(label: string): string {
  return label.replace(/[^a-zA-Z0-9_-]/g, "_").substring(0, 64);
}

/**
 * Content-addressed snapshot storage: write the blob once, then hardlink it
 * into each checkpoint. Falls back to a copy on filesystems without links.
 */
function linkOrCopyBlob(root: string, content: string | Buffer, destPath: string): void {
  const hash = createHash("sha256").update(content).digest("hex");
  const blobDir = path.join(root, CHECKPOINT_DIR, BLOB_DIR);
  const blobPath = path.join(blobDir, hash);
  if (!fs.existsSync(blobPath)) {
    fs.mkdirSync(blobDir, { recursive: true });
    fs.writeFileSync(blobPath, content);
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  try {
    fs.linkSync(blobPath, destPath);
  } catch {
    fs.copyFileSync(blobPath, destPath);
  }
}

function simpleHash(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return Math.abs(hash).toString(36);
}

// ============================================================
// AUTO-CHECKPOINT (Issue #32 P2)
// ============================================================

const RISKY_EDIT_PATTERN = /(migrations?|drizzle|schema|prisma|\.sql$|\.db$)/i;
const AUTO_CP_STATE = ".kuma/hook-state.json";

/** True when the file path looks risky (migration/schema/DB area). */
export function isRiskyEditPath(filePath: string): boolean {
  return RISKY_EDIT_PATTERN.test(filePath);
}

function loadAutoCpDone(root: string): Record<string, boolean> {
  try {
    const fp = path.join(root, AUTO_CP_STATE);
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, "utf-8"));
      return (parsed?.autoCheckpoints as Record<string, boolean>) ?? {};
    }
  } catch { /* fresh */ }
  return {};
}

function saveAutoCpDone(root: string, done: Record<string, boolean>): void {
  try {
    const fp = path.join(root, AUTO_CP_STATE);
    const parsed = fs.existsSync(fp) ? JSON.parse(fs.readFileSync(fp, "utf-8")) : {};
    parsed.autoCheckpoints = done;
    fs.writeFileSync(fp, JSON.stringify(parsed), "utf-8");
  } catch { /* non-critical */ }
}

/**
 * Issue #32 P2 — auto-checkpoint before the first risky edit.
 * Hook-safe: single-file copy only (no DB read-modify-write, so no
 * race with the MCP server). Runs once per file per session window.
 * Returns the checkpoint label when created, null otherwise.
 */
export function maybeAutoCheckpoint(filePath: string): string | null {
  try {
    if (!isRiskyEditPath(filePath)) return null;
    const root = getProjectRoot();
    const done = loadAutoCpDone(root);
    if (done[filePath]) return null;
    const abs = path.isAbsolute(filePath) ? filePath : path.join(root, filePath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return null;
    const label = `auto-pre-${sanitizeLabel(path.basename(filePath))}`;
    const cpDir = path.join(root, CHECKPOINT_DIR, label);
    if (!fs.existsSync(cpDir)) fs.mkdirSync(cpDir, { recursive: true });
    fs.copyFileSync(abs, path.join(cpDir, path.basename(abs)));
    fs.writeFileSync(
      path.join(cpDir, "manifest.json"),
      JSON.stringify({
        label,
        timestamp: Date.now(),
        files: [{ path: filePath, hash: "" }],
        dbSnapshot: false,
        description: `Auto-checkpoint before risky edit of ${filePath} (issue #32)`,
        auto: true,
      } as CheckpointManifest),
      "utf-8",
    );
    done[filePath] = true;
    saveAutoCpDone(root, done);
    return label;
  } catch {
    return null;
  }
}
