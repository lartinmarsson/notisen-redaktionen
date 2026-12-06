import { describeFieldErrors, validateToolArgs } from "../gateway/args.js";
import type { ApprovalStatus, DecideApprovalRequest } from "@redaktionen/shared";
import { and, desc, eq, type SQL } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { approvals } from "../db/schema.js";
import { AppError, badRequest, conflict, notFound } from "../lib/errors.js";
import { logActivity } from "./activity.js";
import { type ApprovalRow, toApproval, type UserRow } from "./serialize.js";

/** Approvals are only ever visible to — and decided by — the bot's owner (S-12). */
export async function loadOwnApproval(ctx: AppContext, user: UserRow, id: string): Promise<ApprovalRow> {
  const [row] = await ctx.db.select().from(approvals).where(eq(approvals.id, id));
  if (!row || row.ownerId !== user.id) throw notFound("Godkännandet");
  return row;
}

export async function listOwnApprovals(
  ctx: AppContext,
  user: UserRow,
  opts: { status?: ApprovalStatus; botId?: string },
): Promise<ApprovalRow[]> {
  const conds: SQL[] = [eq(approvals.ownerId, user.id)];
  if (opts.status) conds.push(eq(approvals.status, opts.status));
  if (opts.botId) conds.push(eq(approvals.botId, opts.botId));
  return ctx.db.select().from(approvals).where(and(...conds)).orderBy(desc(approvals.createdAt)).limit(200);
}

export async function decideApproval(
  ctx: AppContext,
  user: UserRow,
  id: string,
  req: DecideApprovalRequest,
): Promise<ApprovalRow> {
  const approval = await loadOwnApproval(ctx, user, id);
  if (approval.status !== "pending") throw conflict("Godkännandet är redan avgjort.");

  let edited: Record<string, unknown> | null = null;
  if (req.arguments !== undefined) {
    if (req.decision === "deny") throw badRequest("Ändrade argument kan bara skickas med när du tillåter.");
    const tool = await ctx.gateway.lookupTool(approval.tool);
    if (!tool) throw new AppError(500, "internal_error", "Verktyget finns inte längre.");
    const parsed = validateToolArgs(tool, req.arguments);
    if (!parsed.ok) {
      throw new AppError(
        400,
        "validation_error",
        `De ändrade uppgifterna är ogiltiga: ${describeFieldErrors(parsed.fields)}`,
        parsed.fields,
      );
    }
    edited = parsed.data;
  }

  const status: ApprovalStatus =
    req.decision === "allow_once" ? "allowed_once" : req.decision === "allow_always" ? "allowed_always" : "denied";
  // A memory write after outside content, or an action for a colleague's bot (asked_by_other),
  // is always asked: "allow always" covers this call only.
  const storesRule = req.decision === "allow_always" && approval.reason === "rule";
  // The decision and the stored rule commit together: whoever sees the card decided "allow
  // always" (GET /approvals, approval.resolved, the response) also sees the rule.
  const updated = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(approvals)
      .set({
        status,
        editedArguments: edited,
        decidedBy: user.id,
        decidedAt: new Date(),
        ...(req.decision === "allow_always" && !storesRule
          ? {
              resolutionNote:
                approval.reason === "asked_by_other"
                  ? "Gällde bara den här gången: när en kollegas bot frågar frågar jag alltid."
                  : "Gällde bara den här gången: minnesändringar efter innehåll utifrån frågar alltid.",
            }
          : {}),
      })
      .where(and(eq(approvals.id, id), eq(approvals.status, "pending")))
      .returning();
    if (!row) throw conflict("Godkännandet är redan avgjort.");
    if (storesRule) await ctx.gateway.setRule(row.botId, row.tool, { rule: "allow" }, tx);
    return row;
  });

  await logActivity(ctx.db, {
    actorType: "user",
    actorId: user.id,
    type: "approval.decided",
    objectType: "approval",
    objectId: updated.id,
    botId: updated.botId,
    ownerId: updated.ownerId,
    payload: {
      tool: updated.tool,
      decision: req.decision,
      edited: edited !== null,
      runId: updated.runId,
      reason: updated.reason,
      ruleStored: storesRule,
    },
  });
  ctx.realtime.toUser(user.id, { type: "approval.resolved", botId: updated.botId, approval: toApproval(updated) });
  ctx.engine.resume(updated.runId, updated.botId);
  return updated;
}
