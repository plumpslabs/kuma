import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { handleContext, handleMemory, handleSafety } from "./engine/kumaRouter.js";
import { ensureInitialized } from "./engine/kumaAutoInit.js";
import { withCost } from "./engine/costLedger.js";

// ============================================================
// NAMESPACE NORMALIZER
// ============================================================
// Resolves legacy tool names so older skill files and bookmarked
// prompts keep working at the routing level. Only the V3 kernel
// tools are registered on the wire.
// ============================================================

const TOOL_ALIASES: Record<string, string> = {
  "kuma_context": "kuma",
  "kuma_memory": "kuma",
  "kuma_safety": "kuma_safety",
  "kuma_kuma_context": "kuma",
  "kuma_kuma_memory": "kuma",
  "kuma_kuma_safety": "kuma_safety",
  "context": "kuma",
  "memory": "kuma",
  "safety": "kuma_safety",
};

/**
 * Resolve a tool name through the alias map.
 * Returns the canonical tool name, or the original if no alias found.
 */
export function resolveToolName(name: string): string {
  return TOOL_ALIASES[name] || name;
}

// ============================================================
// V3 KERNEL SURFACE
// ============================================================
// Two tools, five actions. Everything else runs inside the
// kernel (hooks, post-edit learning) or on demand in extras.
//
//   kuma         : recall · remember · impact
//   kuma_safety  : checkpoint · restore
//
// The agent should never have to choose from 20+ actions.
// ============================================================

export function registerAllTools(server: McpServer): void {
  // ------------------------------------------------------------
  // kuma — memory & context
  // ------------------------------------------------------------
  const kumaDesc =
    "Kuma kernel: local memory and codebase context. " +
    "`recall` = look up past gotchas, decisions and research (pass `target` for a file's history, `query` for search). " +
    "`remember` = record what future sessions must not rediscover: `kind: gotcha|decision|research`. " +
    "`impact` = blast radius before touching shared code. Content is injected automatically before edits; call this only when you need more.";

  const kumaSchema = {
    action: z.enum(["recall", "remember", "impact"]).describe(
      "recall=look up memory/history, remember=record a gotcha/decision/research note, impact=blast radius for a file or package"
    ),
    query: z.string().optional().describe("recall: search text"),
    target: z.string().optional().describe("recall: file path for history · impact: file or package · remember gotcha: file path or gotcha id"),
    scope: z.string().optional().describe("impact/remember: scope or file path (alias of target)"),
    kind: z.enum(["gotcha", "decision", "research"]).optional().describe("remember: what to record (default gotcha)"),
    content: z.string().optional().describe("remember: the memory itself (bug description, decision text, research note)"),
    title: z.string().optional().describe("remember decision: short title"),
    rationale: z.string().optional().describe("remember decision: why this option won"),
    severity: z.enum(["low", "medium", "high", "critical"]).optional().describe("remember gotcha: severity"),
    status: z.string().optional().describe("remember gotcha: active|verified|resolved|deprecated (resolved archives it)"),
    trigger_command: z.string().optional().describe("remember gotcha: shell command that triggers it"),
    limit: z.number().min(1).max(100).optional().describe("recall: max results"),
  };

  const kumaHandler = async (params: any) => {
    try {
      await ensureInitialized();
      const { result: text } = await withCost("kuma", params.action, async () => {
        const target = params.target || params.scope;
        switch (params.action) {
          case "remember": {
            const kind = params.kind || "gotcha";
            if (kind === "decision") {
              return handleMemory({
                action: "decision",
                title: params.title,
                content: params.content,
                rationale: params.rationale,
                context: params.context,
                outcome: params.outcome,
                target,
              });
            }
            if (kind === "research") {
              return handleMemory({
                action: "research_save",
                scope: params.scope || params.query || "project",
                content: params.content,
                confidence: params.confidence,
              });
            }
            return handleMemory({
              action: "gotcha",
              scope: target,
              id: params.target,
              content: params.content,
              description: params.description,
              severity: params.severity,
              status: params.status,
              trigger_command: params.trigger_command,
            });
          }
          case "impact":
            return handleContext({ action: "impact", target: target || "project" });
          case "recall":
          default: {
            if (params.target) return handleContext({ action: "history", target: params.target });
            return handleMemory({ action: "search", query: params.query || params.scope, limit: params.limit });
          }
        }
      });
      return { content: [{ type: "text" as const, text }] };
    } catch (err) {
      return { content: [{ type: "text" as const, text: `Error in kuma: ${err}` }], isError: true };
    }
  };

  server.tool("kuma", kumaDesc, kumaSchema, kumaHandler);

  // ------------------------------------------------------------
  // kuma_safety — snapshots
  // ------------------------------------------------------------
  const safetyDesc =
    "Kuma safety kernel: the one rollback mechanism. " +
    "`checkpoint` = snapshot before risky work (label required). " +
    "`restore` = restore a labeled snapshot. Nothing else is exposed; guard and post-edit checks run automatically.";

  const safetySchema = {
    action: z.enum(["checkpoint", "restore"]).describe("checkpoint=snapshot now, restore=roll back to a label"),
    label: z.string().describe("Snapshot label, e.g. pre-refactor-auth"),
    description: z.string().optional().describe("checkpoint: what this snapshot is for"),
  };

  const safetyHandler = async (params: any) => {
    try {
      await ensureInitialized();
      const { result: text } = await withCost("kuma_safety", params.action, () =>
        handleSafety({
          action: params.action === "restore" ? "rollback_label" : "checkpoint",
          label: params.label,
          description: params.description,
        }),
      );
      return { content: [{ type: "text" as const, text }] };
    } catch (err) {
      return { content: [{ type: "text" as const, text: `Error in kuma_safety: ${err}` }], isError: true };
    }
  };

  server.tool("kuma_safety", safetyDesc, safetySchema, safetyHandler);

  console.error("[Manifest] Registered V3 kernel: kuma (recall/remember/impact) + kuma_safety (checkpoint/restore).");

  // ------------------------------------------------------------
  // STRICT-CLIENT COMPAT (OpenCode): the MCP SDK emits a `$schema`
  // meta key inside every tool's `inputSchema` (via zodToJsonSchema).
  // The MCP tool meta-schema forbids `$schema`, and strict clients
  // such as OpenCode reject the `tools/list` response with
  // "The request contains invalid parameters. Check the request body
  // for any errors or inconsistencies." — which crashes Kuma on load.
  // Strip the non-arg keys so the advertised schema is spec-compliant.
  // ------------------------------------------------------------
  const baseServer = server.server as unknown as {
    _requestHandlers?: Map<string, (req: unknown, extra: unknown) => unknown>;
    removeRequestHandler: (m: string) => void;
    setRequestHandler: (s: unknown, h: (req: unknown, extra: unknown) => unknown) => void;
  };
  const existingListHandler = baseServer._requestHandlers?.get("tools/list");
  if (existingListHandler) {
    const stripSchemaMeta = (schema: Record<string, unknown> | undefined): void => {
      if (!schema || typeof schema !== "object") return;
      for (const key of ["$schema", "$id", "id", "title", "definitions", "$defs"]) {
        delete schema[key];
      }
    };
    baseServer.removeRequestHandler("tools/list");
    baseServer.setRequestHandler(ListToolsRequestSchema, async (request: unknown, extra: unknown) => {
      const result = (await existingListHandler(request, extra)) as
        | { tools?: Array<{ inputSchema?: Record<string, unknown>; outputSchema?: Record<string, unknown> }> }
        | undefined;
      for (const tool of result?.tools ?? []) {
        stripSchemaMeta(tool.inputSchema);
        stripSchemaMeta(tool.outputSchema);
      }
      return result as unknown;
    });
  }
}
