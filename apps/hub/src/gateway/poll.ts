import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { and, eq } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { accessAllows } from "../connectors/classify.js";
import { describeError, isConnectionError } from "../connectors/pool.js";
import { isSharedAuth } from "../connectors/service.js";
import { ConnectorUnavailableError, NeedsAuthError } from "../connectors/types.js";
import { connectors, connectorTools } from "../db/schema.js";
import { isForbidden } from "./rules.js";

/**
 * M7 step C (R-08): the hub, not a model, calls a connector's read tool to look for new mail or files.
 * Every check a bot's own call gets applies on every poll, and more: the tool must be reviewed by an admin
 * as a read tool with no action categories, unchanged since, with the bot's rule "allow" (a poll never
 * creates an approval card). Never-allowed categories (G-06) and any write class are refused outright.
 * Always the bot owner's own connection (S-05).
 */
export interface PollToolInput {
  botId: string;
  ownerId: string;
  connectorId: string;
  /** The server's own tool name. */
  tool: string;
  args: Record<string, unknown>;
  signal: AbortSignal;
}

/**
 * refused: the tool may not be polled (the trigger pauses, `code` says why); needs_auth: the owner must sign in
 * (or connect) first, not a failure; failed: the call failed (counts towards R-05).
 */
export type PollToolResult =
  | { kind: "ok"; result: unknown }
  | { kind: "refused"; code: string; message: string }
  | { kind: "needs_auth"; code: string; message: string }
  | { kind: "failed"; code: string; message: string };

export type PollRefusalCode =
  | "connector_gone"
  | "connector_disabled"
  | "connector_tool_unavailable"
  | "forbidden"
  | "not_read_tool"
  | "not_reviewed"
  | "changed_since_review"
  | "connector_no_access"
  | "tool_disabled"
  | "tool_blocked"
  | "needs_approval";

export async function pollTool(app: AppContext, input: PollToolInput): Promise<PollToolResult> {
  const [connector] = await app.db.select().from(connectors).where(eq(connectors.id, input.connectorId));
  const refuse = (code: PollRefusalCode, message: string): PollToolResult => ({ kind: "refused", code, message });
  if (!connector) return refuse("connector_gone", "Kopplingen finns inte längre.");
  const name = connector.name;
  if (!connector.enabled) return refuse("connector_disabled", `Kopplingen ${name} är avstängd av en admin.`);
  const [row] = await app.db
    .select()
    .from(connectorTools)
    .where(and(eq(connectorTools.connectorId, connector.id), eq(connectorTools.name, input.tool)));
  if (!row || !row.available) return refuse("connector_tool_unavailable", `Verktyget ${input.tool} finns inte längre hos ${name}.`);
  const tool = app.connectors.toolFromRow(row, connector);
  // G-06 first, whatever else is true.
  if (isForbidden(tool.categories) || isForbidden(row.categories)) {
    return refuse("forbidden", `${input.tool} hos ${name} gör något som aldrig är tillåtet och kan inte bevakas.`);
  }
  if (tool.changedSinceReview) {
    return refuse("changed_since_review", `${input.tool} hos ${name} har ändrats sedan en admin granskade det. En admin behöver granska det igen.`);
  }
  if (!row.reviewed) return refuse("not_reviewed", `${input.tool} hos ${name} är inte granskat av en admin ännu.`);
  if (tool.toolClass !== "read" || tool.categories.length > 0) {
    return refuse("not_read_tool", `${input.tool} hos ${name} är inte klassat som ett rent läsverktyg och kan inte bevakas.`);
  }
  const access = await app.connectors.access(input.botId, connector.id);
  if (access === "off" || !accessAllows(access, "read")) return refuse("connector_no_access", `Boten har inte längre tillgång till ${name}.`);
  const eff = await app.gateway.effectiveRule(input.botId, tool);
  if (!eff.enabled) return refuse("tool_disabled", `${input.tool} är avstängt för boten.`);
  if (eff.rule === "block") return refuse("tool_blocked", `Ägaren har spärrat ${input.tool} för boten.`);
  // A poll never asks: a tool that would need the owner's approval cannot be polled.
  if (eff.rule !== "allow") return refuse("needs_approval", `${input.tool} kräver godkännande för boten och kan därför inte bevakas.`);

  if (!isSharedAuth(connector.authMode)) {
    const conn = await app.connectors.connection(connector.id, input.ownerId);
    if (!conn) return { kind: "needs_auth", code: "connector_not_connected", message: `Ägaren har inte kopplat sitt konto hos ${name}.` };
    if (conn.status === "needs_auth") {
      return { kind: "needs_auth", code: "connector_needs_auth", message: `${name} kräver att ägaren loggar in igen.` };
    }
  }

  let result: unknown;
  try {
    result = await app.connectors.pool.callTool(connector.id, input.ownerId, input.tool, input.args, input.signal);
  } catch (err) {
    const needsAuth =
      err instanceof NeedsAuthError ||
      (!isSharedAuth(connector.authMode) && (await app.connectors.connection(connector.id, input.ownerId))?.status === "needs_auth");
    if (needsAuth) return { kind: "needs_auth", code: "connector_needs_auth", message: `${name} kräver att ägaren loggar in igen.` };
    if (err instanceof McpError && err.code === ErrorCode.RequestTimeout) {
      return { kind: "failed", code: "connector_timeout", message: `${name} svarade inte i tid.` };
    }
    if (err instanceof ConnectorUnavailableError) return { kind: "failed", code: err.code, message: err.message };
    if (isConnectionError(err)) return { kind: "failed", code: "connector_connection_lost", message: `Anslutningen till ${name} bröts.` };
    return { kind: "failed", code: "connector_unreachable", message: `Anropet till ${name} misslyckades: ${describeError(err).slice(0, 300)}` };
  }
  if ((result as { isError?: unknown } | null)?.isError === true) {
    // The server's own error text is outside content: not shown, only the code.
    return { kind: "failed", code: "connector_error", message: `${name} svarade med ett fel.` };
  }
  return { kind: "ok", result };
}
