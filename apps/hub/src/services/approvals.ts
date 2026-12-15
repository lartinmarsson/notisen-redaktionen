import { describeFieldErrors, validateToolArgs } from "../gateway/args.js";
import { OUTSIDE_LIMITS_PREFIX } from "../gateway/limits.js";
import type { ApprovalStatus, DecideApprovalRequest } from "@redaktionen/shared";
import { and, desc, eq, type SQL } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { approvals, browserSiteRules } from "../db/schema.js";
import { toSiteRule } from "../browser/logins.js";
import { AppError, badRequest, conflict, notFound } from "../lib/errors.js";
import { logActivity } from "./activity.js";
import { type ApprovalRow, toApproval, type UserRow } from "./serialize.js";

/** Approvals are only ever visible to — and decided by — the bot's owner (S-12). */
export async function loadOwnApproval(ctx: AppContext, user: UserRow, id: string): Promise<ApprovalRow> {
  const [row] = await ctx.db.select().from(approvals).where(eq(approvals.id, id));
  if (!row || row.ownerId !== user.id) throw notFound("Godkännandet");
  return row;
}

/**
 * M8 step A (G-04): the owner, or the owner's substitute while it applies (a pending card they may decide, or one
 * they decided). Anyone else: 404, as before. For a decision (`forDecision`) the substitute's access does not
 * depend on the card still being pending: a card the owner decided first answers 409, as it does for the owner.
 */
export async function loadApprovalFor(
  ctx: AppContext,
  user: UserRow,
  id: string,
  opts: { forDecision?: boolean } = {},
): Promise<{ row: ApprovalRow; asSubstitute: boolean }> {
  const [row] = await ctx.db.select().from(approvals).where(eq(approvals.id, id));
  if (!row) throw notFound("Godkännandet");
  if (row.ownerId === user.id) return { row, asSubstitute: false };
  if (row.decidedAsSubstitute && row.decidedBy === user.id) return { row, asSubstitute: true };
  const may = opts.forDecision ? await ctx.substitutes.substitutesFor(user, row) : await ctx.substitutes.canDecide(user, row);
  if (may) return { row, asSubstitute: true };
  throw notFound("Godkännandet");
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

/** Tools with the leak guard for addresses (their external_content cards are about the address). */
const ADDRESS_TOOLS = new Set(["web_fetch", "browser_open"]);

export async function decideApproval(
  ctx: AppContext,
  user: UserRow,
  id: string,
  req: DecideApprovalRequest,
): Promise<ApprovalRow> {
  const { row: approval, asSubstitute } = await loadApprovalFor(ctx, user, id, { forDecision: true });
  if (approval.status !== "pending") throw conflict("Godkännandet är redan avgjort.");
  // G-04: a substitute decides this one card; rules (and site rules) stay the owner's.
  if (asSubstitute && req.decision === "allow_always") {
    throw new AppError(403, "substitute_owner_only", "Som ersättare kan du tillåta en gång eller neka. Tillåt alltid kan bara ägaren välja.");
  }

  // ask_owner: answered with one of its answers (allow_once + choice) or denied; never edited, never a rule.
  const isChoice = approval.reason === "choice";
  let chosen: number | null = null;
  if (isChoice) {
    if (req.arguments !== undefined) throw badRequest("En fråga kan inte ändras, bara besvaras.");
    if (req.decision === "allow_always") throw badRequest("Välj ett av svaren.");
    if (req.decision === "allow_once") {
      if (req.choice === undefined || !approval.choice || req.choice >= approval.choice.alternatives.length) {
        throw badRequest("Välj ett av svaren.");
      }
      chosen = req.choice;
    }
  } else if (req.choice !== undefined) {
    throw badRequest("Bara en fråga från boten har svar att välja.");
  }
  const chosenAlt = chosen === null ? null : approval.choice!.alternatives[chosen]!;

  let edited: Record<string, unknown> | null = null;
  if (req.arguments !== undefined) {
    if (req.decision === "deny") throw badRequest("Ändrade argument kan bara skickas med när du tillåter.");
    if (approval.tool === "forget" || approval.tool === "configure_models") {
      throw badRequest("Förslaget kan bara godkännas eller nekas.");
    }
    let args = req.arguments;
    if (approval.tool === "remember") {
      // Clients may post the edited text alone or echo the other, unchanged fields.
      // The card is authoritative for the target, scope, revision and expiry.
      if (Object.entries(args).some(([key, value]) => key !== "text" && approval.arguments[key] !== value)) {
        throw badRequest("Bara anteckningens text kan ändras här.");
      }
      args = { ...approval.arguments, text: args.text };
    }
    const tool = await ctx.gateway.lookupTool(approval.tool);
    if (!tool) throw new AppError(500, "internal_error", "Verktyget finns inte längre.");
    const parsed = validateToolArgs(tool, args);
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

  // A memory write after outside content, or an action for a colleague's bot (asked_by_other),
  // is always asked: "allow always" covers this call only.
  // Never a rule from a card outside the limits ("Tillåt inom gränser" would become allow without limits),
  // nor for an app tool no admin has reviewed (it would only count as the default anyway, see ruleAllowed).
  const outsideLimits = approval.reason === "rule" && approval.summary.startsWith(OUTSIDE_LIMITS_PREFIX);
  const unreviewed =
    req.decision === "allow_always" && approval.reason === "rule" && approval.connectorId !== null && !outsideLimits
      ? await ctx.gateway.lookupTool(approval.tool).then((t) => !t || (!!t.connector && t.reviewed !== true))
      : false;
  const storesRule = req.decision === "allow_always" && approval.reason === "rule" && !outsideLimits && !unreviewed;
  const status: ApprovalStatus = storesRule ? "allowed_always"
    : req.decision === "allow_once" || req.decision === "allow_always" ? "allowed_once" : "denied";
  // W-07: on a browser card "allow always" means "on this site": a site rule for bot + domain,
  // never a tool rule that would let the bot click anywhere.
  const siteRule = storesRule && approval.browser && approval.browser.action !== "fill_login" ? approval.browser.domain : null;
  let createdRule = null as typeof browserSiteRules.$inferSelect | null;
  // The decision and the stored rule commit together: whoever sees the card decided "allow
  // always" (GET /approvals, approval.resolved, the response) also sees the rule.
  const updated = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(approvals)
      .set({
        status,
        editedArguments: edited,
        ...(chosen !== null ? { choice: { ...approval.choice!, chosen } } : {}),
        decidedBy: user.id,
        decidedByName: user.name,
        decidedAsSubstitute: asSubstitute,
        decidedAt: new Date(),
        ...(req.decision === "allow_always" && !storesRule
          ? {
              resolutionNote: outsideLimits
                ? "Gällde bara den här gången: anropet låg utanför gränserna, och gränserna gäller som förut."
                : unreviewed
                ? "Gällde bara den här gången: verktyget är inte granskat av en admin, så det frågar varje gång."
                : approval.reason === "asked_by_other"
                  ? "Gällde bara den här gången: när en kollegas bot frågar frågar jag alltid."
                  : approval.reason === "external_content" && ADDRESS_TOOLS.has(approval.tool)
                    ? "Gällde bara den här gången: en adress som inte finns i något du skrivit eller i något uppdraget läst frågar alltid efter innehåll utifrån."
                    : approval.reason === "external_content" && approval.tool === "schedule_followup"
                      ? "Gällde bara den här gången: en uppföljning som bokas efter innehåll utifrån frågar alltid."
                    : approval.reason === "external_content" && approval.tool === "propose_skill"
                      ? "Gällde bara den här gången: ett förslag på färdighet sparas bara med ditt ja, varje gång."
                      : approval.reason === "external_content"
                        ? approval.tool === "remember" || approval.tool === "forget"
                          ? "Gällde bara den här gången: minnesändringar efter innehåll utifrån frågar alltid."
                          : "Godkännandet gällde bara den här åtgärden eftersom boten hade läst innehåll utifrån."
                        : approval.reason === "skill"
                          ? "Gällde bara den här gången: färdigheten som används frågar alltid för det här verktyget."
                          : approval.reason === "strong_login"
                            ? "Gällde bara den här gången: efter en inloggning i webbläsaren frågar varje handling tills webbläsarsessionen är slut."
                            : "Gällde bara den här gången.",
            }
          : {}),
      })
      .where(and(eq(approvals.id, id), eq(approvals.status, "pending")))
      .returning();
    if (!row) throw conflict("Godkännandet är redan avgjort.");
    if (siteRule) {
      const [rule] = await tx
        .insert(browserSiteRules)
        .values({ botId: row.botId, domain: siteRule, createdBy: user.id })
        .onConflictDoNothing()
        .returning();
      createdRule = rule ?? null;
      await tx
        .update(approvals)
        .set({ resolutionNote: `Tillåts alltid på ${siteRule} för den här boten.` })
        .where(eq(approvals.id, row.id));
      row.resolutionNote = `Tillåts alltid på ${siteRule} för den här boten.`;
    } else if (storesRule) await ctx.gateway.setRule(row.botId, row.tool, { rule: "allow" }, tx);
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
      // The index and the tool, never the answer's text: it comes from the owner's conversation (U-04).
      ...(chosenAlt ? { choice: { index: chosen, tool: chosenAlt.tool } } : {}),
      ...(siteRule ? { siteRule } : {}),
      ...(asSubstitute ? { asSubstitute: true } : {}),
    },
  });
  if (createdRule) {
    await logActivity(ctx.db, {
      actorType: "user",
      actorId: user.id,
      type: "browser.site_rule_created",
      objectType: "browser_site_rule",
      objectId: createdRule.id,
      botId: createdRule.botId,
      ownerId: user.id,
      payload: { domain: createdRule.domain },
    });
    ctx.realtime.toUser(user.id, { type: "browser_site_rule.updated", botId: createdRule.botId, rule: toSiteRule(createdRule), deleted: false });
  }
  // To the owner (also when a substitute decided); the substitutes follow through SubstituteService.
  ctx.realtime.toUser(updated.ownerId, { type: "approval.resolved", botId: updated.botId, approval: toApproval(updated) });
  ctx.engine.resume(updated.runId, updated.botId);
  return updated;
}
