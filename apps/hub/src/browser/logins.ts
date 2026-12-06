import type { BrowserLoginRequest, BrowserLoginStatus, BrowserSiteRule, BrowserStrongLogin, InboxItem } from "@redaktionen/shared";
import { and, asc, desc, eq, lt, type SQL } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { bots, browserLogins, browserSiteRules } from "../db/schema.js";
import { conflict, notFound } from "../lib/errors.js";
import { logActivity } from "../services/activity.js";
import type { UserRow } from "../services/serialize.js";
import { BANKID } from "./page.js";

export type BrowserLoginRow = typeof browserLogins.$inferSelect;

export function toSiteRule(r: typeof browserSiteRules.$inferSelect): BrowserSiteRule {
  return { id: r.id, botId: r.botId, domain: r.domain, createdAt: r.createdAt.toISOString() };
}

export function toBrowserLogin(r: BrowserLoginRow): BrowserLoginRequest {
  return {
    id: r.id,
    botId: r.botId,
    runId: r.runId,
    threadId: r.threadId,
    url: r.url,
    domain: r.domain,
    reason: r.reason,
    status: r.status,
    expiresAt: r.expiresAt.toISOString(),
    resolvedAt: r.resolvedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  };
}

/**
 * "Logga in åt mig" (W-04–W-06). A bot that meets a login, 2FA or BankID calls
 * browser_request_login: the gateway creates a request here and the run parks on it
 * (runs.state.pending.loginId; it survives a restart). The owner logs in in the live view and
 * presses Klar — or cancels, or the request expires — and the run continues with that result.
 * Nothing the owner types passes through here: only the request and its outcome are stored.
 */
export class BrowserLoginService {
  constructor(private readonly app: AppContext) {}

  async create(input: {
    ownerId: string;
    botId: string;
    runId: string;
    threadId: string;
    toolCallId: string;
    url: string;
    domain: string;
    reason: string;
  }): Promise<BrowserLoginRow> {
    const { db } = this.app;
    const [row] = await db
      .insert(browserLogins)
      .values({ ...input, reason: input.reason.slice(0, 500), expiresAt: new Date(Date.now() + this.app.config.approvalTtlMs) })
      .returning();
    await logActivity(db, {
      actorType: "bot",
      actorId: input.botId,
      type: "browser.login_requested",
      objectType: "browser_login",
      objectId: row!.id,
      botId: input.botId,
      ownerId: input.ownerId,
      payload: { runId: input.runId, domain: input.domain },
    });
    this.publish(row!);
    await this.app.notifications
      .notify({
        userId: input.ownerId,
        kind: "browser_login",
        botId: input.botId,
        title: "En bot behöver att du loggar in åt den",
        body: `Logga in på ${input.domain} i webbläsarens live-vy och tryck Klar.`,
        link: { type: "browser_login", id: row!.id },
      })
      .catch((err) => console.error("notify browser login failed", err));
    return row!;
  }

  private publish(row: BrowserLoginRow): void {
    this.app.realtime.toUser(row.ownerId, { type: "browser_login.updated", botId: row.botId, login: toBrowserLogin(row) });
  }

  async find(id: string): Promise<BrowserLoginRow | null> {
    const [row] = await this.app.db.select().from(browserLogins).where(eq(browserLogins.id, id));
    return row ?? null;
  }

  async loadOwn(user: UserRow, id: string): Promise<BrowserLoginRow> {
    const row = await this.find(id);
    if (!row || row.ownerId !== user.id) throw notFound("Inloggningen");
    return row;
  }

  async list(user: UserRow, q: { status?: BrowserLoginStatus; botId?: string }): Promise<BrowserLoginRow[]> {
    const conds: SQL[] = [eq(browserLogins.ownerId, user.id)];
    if (q.status) conds.push(eq(browserLogins.status, q.status));
    if (q.botId) conds.push(eq(browserLogins.botId, q.botId));
    return this.app.db
      .select()
      .from(browserLogins)
      .where(and(...conds))
      .orderBy(desc(browserLogins.createdAt))
      .limit(100);
  }

  /** The newest pending request's page (the live view opens it when the browser is blank). */
  async pendingUrl(ownerId: string): Promise<string | null> {
    const [row] = await this.app.db
      .select({ url: browserLogins.url })
      .from(browserLogins)
      .where(and(eq(browserLogins.ownerId, ownerId), eq(browserLogins.status, "pending")))
      .orderBy(desc(browserLogins.createdAt))
      .limit(1);
    return row?.url ?? null;
  }

  /** Klar or Avbryt from the owner; the parked run continues. */
  async decide(user: UserRow, id: string, outcome: "done" | "cancelled"): Promise<BrowserLoginRow> {
    await this.loadOwn(user, id);
    const row = await this.close(id, outcome);
    if (!row) throw conflict("Inloggningen är redan avslutad.");
    const strong = outcome === "done" ? this.markStrongLogin(user, row) : null;
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: user.id,
      type: outcome === "done" ? "browser.login_done" : "browser.login_cancelled",
      objectType: "browser_login",
      objectId: row.id,
      botId: row.botId,
      ownerId: row.ownerId,
      payload: { runId: row.runId, domain: row.domain, ...(strong ? { strongLogin: true, bankId: strong.bankId } : {}) },
    });
    this.app.engine.resume(row.runId, row.botId);
    return row;
  }

  /**
   * G-08 (milestone 8 step B): a person logged in by hand in the owner's browser, so the session now acts as
   * them (BankID or another strong login). Until the browser session ends, every bot action in it asks — even
   * on a site the bot may otherwise act on (see the browser tools' sitePolicy).
   */
  private markStrongLogin(user: UserRow, row: BrowserLoginRow): BrowserStrongLogin | null {
    const bankId = BANKID.test(row.reason) || BANKID.test(row.domain);
    const mark: BrowserStrongLogin = {
      byUserId: user.id,
      byName: user.name,
      domain: row.domain,
      bankId,
      since: new Date().toISOString(),
      note: bankId ? `Inloggad med BankID av ${user.name} – varje handling frågar.` : `Inloggad av ${user.name} – varje handling frågar.`,
    };
    this.app.browser.markStrongLogin(row.ownerId, mark);
    return this.app.browser.strongLogin(row.ownerId);
  }

  private async close(id: string, status: BrowserLoginStatus): Promise<BrowserLoginRow | null> {
    const [row] = await this.app.db
      .update(browserLogins)
      .set({ status, resolvedAt: new Date() })
      .where(and(eq(browserLogins.id, id), eq(browserLogins.status, "pending")))
      .returning();
    if (row) this.publish(row);
    return row ?? null;
  }

  /** Requests past their time expire; their runs continue and the bot says so. */
  async expire(): Promise<void> {
    const rows = await this.app.db
      .update(browserLogins)
      .set({ status: "expired", resolvedAt: new Date() })
      .where(and(eq(browserLogins.status, "pending"), lt(browserLogins.expiresAt, new Date())))
      .returning();
    for (const row of rows) {
      this.publish(row);
      await logActivity(this.app.db, {
        actorType: "system",
        type: "browser.login_expired",
        objectType: "browser_login",
        objectId: row.id,
        botId: row.botId,
        ownerId: row.ownerId,
        payload: { runId: row.runId, domain: row.domain },
      });
      this.app.engine.resume(row.runId, row.botId);
    }
  }

  /** The run ended another way (stopped …): its open request closes as cancelled. */
  async runEnded(runId: string): Promise<void> {
    const rows = await this.app.db
      .update(browserLogins)
      .set({ status: "cancelled", resolvedAt: new Date() })
      .where(and(eq(browserLogins.runId, runId), eq(browserLogins.status, "pending")))
      .returning();
    for (const row of rows) this.publish(row);
  }

  /** What the parked tool call returns to the model. */
  resultFor(row: BrowserLoginRow | null): { ok: boolean; text: string } {
    if (!row) return { ok: false, text: "Fel: Inloggningsförfrågan finns inte längre." };
    switch (row.status) {
      case "done":
        return {
          ok: true,
          text: `Ägaren har loggat in på ${row.domain} och tryckt Klar. Läs sidan igen med browser_read och fortsätt med uppgiften. Om sidan fortfarande vill ha inloggning: be om det igen med browser_request_login.`,
        };
      case "cancelled":
        return { ok: false, text: `Fel: Ägaren avbröt inloggningen på ${row.domain}. Försök inte logga in själv; berätta vad som återstår.` };
      case "expired":
        return {
          ok: false,
          text: `Fel: Ingen loggade in på ${row.domain} innan förfrågan gick ut. Berätta för ägaren att uppgiften väntar på inloggning.`,
        };
      default:
        return { ok: false, text: "Fel: Inloggningen pågår fortfarande." };
    }
  }

  async inboxItems(user: UserRow): Promise<InboxItem[]> {
    const rows = await this.app.db
      .select({ login: browserLogins, botName: bots.name })
      .from(browserLogins)
      .innerJoin(bots, eq(bots.id, browserLogins.botId))
      .where(and(eq(browserLogins.ownerId, user.id), eq(browserLogins.status, "pending")))
      .orderBy(asc(browserLogins.createdAt));
    return rows.map((r) => ({ kind: "browser_login" as const, login: toBrowserLogin(r.login), botName: r.botName }));
  }

  /** Taking over is logged (when, by whom) — never what was typed. */
  async logTakeover(userId: string, on: boolean): Promise<void> {
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: userId,
      type: on ? "browser.takeover_started" : "browser.takeover_ended",
      objectType: "browser",
      ownerId: userId,
      payload: {},
    }).catch(() => undefined);
  }
}
