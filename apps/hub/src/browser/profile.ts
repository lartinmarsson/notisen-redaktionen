import type { BrowserProfile, BrowserStrongLogin } from "@redaktionen/shared";
import { and, desc, eq } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { browserStrongLogins } from "../db/schema.js";
import { badRequest } from "../lib/errors.js";
import { logActivity } from "../services/activity.js";
import type { UserRow } from "../services/serialize.js";
import { BANKID, siteKeyOf } from "./page.js";

type MarkRow = typeof browserStrongLogins.$inferSelect;

export function toStrongLogin(r: MarkRow): BrowserStrongLogin {
  return { byUserId: r.byUserId, byName: r.byName, domain: r.domain, bankId: r.bankId, since: r.since.toISOString(), note: r.note };
}

/**
 * G-08 (milestone 8 steps B and C): sites a person logged in to by hand in the owner's browser profile. The
 * profile keeps its cookies on disk, so such a site may stay logged in across idle closes, restarts and crashes;
 * the mark is therefore stored and stays until the owner logs out of the site ("Logga ut från sajten": its
 * cookies and storage are cleared) or resets the browser (the whole profile is deleted). While a site has a mark,
 * every bot action there asks (the browser tools' policy). There is no expiry: a mark that ran out while the
 * cookies still worked would let the bots act unasked.
 */
export class BrowserProfileService {
  constructor(private readonly app: AppContext) {}

  async list(ownerId: string): Promise<BrowserStrongLogin[]> {
    const rows = await this.app.db
      .select()
      .from(browserStrongLogins)
      .where(eq(browserStrongLogins.ownerId, ownerId))
      .orderBy(desc(browserStrongLogins.since));
    return rows.map(toStrongLogin);
  }

  async view(ownerId: string): Promise<BrowserProfile> {
    return { state: this.app.browser.status(ownerId).state, strongLogins: await this.list(ownerId) };
  }

  /**
   * The mark that makes an action on this page ask, or null. The page's site key decides; when the page has no
   * site (blank, or an address that cannot be read), any mark of the owner applies — the safe fallback.
   */
  async markFor(ownerId: string, hostOrUrl: string): Promise<BrowserStrongLogin | null> {
    const key = siteKeyOf(hostOrUrl);
    const conds = [eq(browserStrongLogins.ownerId, ownerId)];
    if (key) conds.push(eq(browserStrongLogins.domain, key));
    const [row] = await this.app.db
      .select()
      .from(browserStrongLogins)
      .where(and(...conds))
      .orderBy(desc(browserStrongLogins.since))
      .limit(1);
    return row ? toStrongLogin(row) : null;
  }

  /**
   * The owner pressed Klar on a hand-over: the request's site and the site the browser shows now (a login may end
   * on another domain) are marked. Returns the mark for the request's site.
   */
  async mark(user: UserRow, login: { id: string; ownerId: string; domain: string; reason: string }): Promise<BrowserStrongLogin | null> {
    const current = this.app.browser.status(login.ownerId).url ?? "";
    const keys = [...new Set([siteKeyOf(login.domain), siteKeyOf(current)].filter(Boolean))];
    if (keys.length === 0) return null;
    const bankId = BANKID.test(login.reason) || BANKID.test(login.domain) || BANKID.test(current);
    const note = bankId ? `Inloggad med BankID av ${user.name} – varje handling frågar.` : `Inloggad av ${user.name} – varje handling frågar.`;
    const since = new Date();
    for (const domain of keys) {
      await this.app.db
        .insert(browserStrongLogins)
        .values({ ownerId: login.ownerId, domain, byUserId: user.id, byName: user.name, bankId, note, since })
        .onConflictDoUpdate({
          target: [browserStrongLogins.ownerId, browserStrongLogins.domain],
          set: { byUserId: user.id, byName: user.name, bankId, note, since },
        });
      await logActivity(this.app.db, {
        actorType: "user",
        actorId: user.id,
        type: "browser.strong_login_marked",
        objectType: "browser",
        ownerId: login.ownerId,
        payload: { domain, bankId, loginId: login.id },
      });
    }
    await this.publish(login.ownerId);
    return this.markFor(login.ownerId, keys[0]!);
  }

  /** "Logga ut från <sajt>": the site's cookies and storage go first; only then the mark. */
  async logout(user: UserRow, domain: string): Promise<BrowserProfile> {
    const key = siteKeyOf(domain);
    if (!key) throw badRequest("Ange sajten att logga ut från, till exempel bank.se.");
    await this.app.browser.clearSite(user.id, key);
    const removed = await this.app.db
      .delete(browserStrongLogins)
      .where(and(eq(browserStrongLogins.ownerId, user.id), eq(browserStrongLogins.domain, key)))
      .returning({ id: browserStrongLogins.id });
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: user.id,
      type: "browser.site_logged_out",
      objectType: "browser",
      ownerId: user.id,
      payload: { domain: key, hadMark: removed.length > 0 },
    });
    return this.publish(user.id);
  }

  /** "Återställ webbläsaren": the whole profile is deleted from disk, and every mark with it. */
  async reset(user: UserRow): Promise<BrowserProfile> {
    await this.app.browser.resetProfile(user.id);
    const removed = await this.app.db
      .delete(browserStrongLogins)
      .where(eq(browserStrongLogins.ownerId, user.id))
      .returning({ domain: browserStrongLogins.domain });
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: user.id,
      type: "browser.profile_reset",
      objectType: "browser",
      ownerId: user.id,
      payload: { marks: removed.map((r) => r.domain) },
    });
    return this.publish(user.id);
  }

  private async publish(ownerId: string): Promise<BrowserProfile> {
    const profile = await this.view(ownerId);
    this.app.realtime.toUser(ownerId, { type: "browser_profile.updated", profile });
    return profile;
  }
}
