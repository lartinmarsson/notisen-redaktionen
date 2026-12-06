import type { CreateVaultLoginRequest, UpdateVaultLoginRequest, VaultAccess, VaultLogin, VaultProviderInfo, VaultUsage } from "@redaktionen/shared";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { AppContext } from "../context.js";
import type { DbOrTx } from "../db/client.js";
import { bots, vaultAccess, vaultItems, vaultUsage } from "../db/schema.js";
import { decryptSecret, encryptSecret } from "../lib/crypto.js";
import { badRequest, notFound } from "../lib/errors.js";
import { logActivity } from "../services/activity.js";
import type { UserRow } from "../services/serialize.js";
import { siteMatches } from "./page.js";

/** A login as a provider lists it: never the password. */
export interface VaultLoginInfo {
  id: string;
  title: string;
  site: string;
  username: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Where logins live (A-01). The hub keeps who may use a login and how (vault_access) and every
 * use (vault_usage); the provider only stores username + password (A-05: never cards or BankID).
 * `reveal` is the one way a password leaves a provider, and the hub only ever writes it straight
 * into page fields (A-03).
 */
export interface VaultProvider {
  readonly info: VaultProviderInfo;
  list(ownerId: string): Promise<VaultLoginInfo[]>;
  get(ownerId: string, id: string): Promise<VaultLoginInfo | null>;
  reveal(ownerId: string, id: string): Promise<{ username: string; password: string } | null>;
  /** Providers the hub can write to (the development vault). */
  create?(ownerId: string, input: CreateVaultLoginRequest): Promise<VaultLoginInfo>;
  update?(ownerId: string, id: string, patch: UpdateVaultLoginRequest): Promise<VaultLoginInfo | null>;
  delete?(ownerId: string, id: string): Promise<boolean>;
}

/** The development vault: rows in the hub's database, the password encrypted with SECRETS_KEY. */
export class DevVaultProvider implements VaultProvider {
  readonly info: VaultProviderInfo = { id: "dev", label: "Utvecklingsvalv (lokalt, krypterat med hubbens nyckel)", development: true };
  constructor(
    private readonly db: DbOrTx,
    private readonly key: Buffer,
  ) {}

  private info_(r: typeof vaultItems.$inferSelect): VaultLoginInfo {
    return { id: r.id, title: r.title, site: r.site, username: r.username, createdAt: r.createdAt, updatedAt: r.updatedAt };
  }

  async list(ownerId: string): Promise<VaultLoginInfo[]> {
    const rows = await this.db.select().from(vaultItems).where(eq(vaultItems.ownerId, ownerId)).orderBy(vaultItems.title);
    return rows.map((r) => this.info_(r));
  }

  async get(ownerId: string, id: string): Promise<VaultLoginInfo | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const [r] = await this.db
      .select()
      .from(vaultItems)
      .where(and(eq(vaultItems.id, id), eq(vaultItems.ownerId, ownerId)));
    return r ? this.info_(r) : null;
  }

  async reveal(ownerId: string, id: string): Promise<{ username: string; password: string } | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const [r] = await this.db
      .select()
      .from(vaultItems)
      .where(and(eq(vaultItems.id, id), eq(vaultItems.ownerId, ownerId)));
    return r ? { username: r.username, password: decryptSecret(r.passwordEncrypted, this.key) } : null;
  }

  async create(ownerId: string, input: CreateVaultLoginRequest): Promise<VaultLoginInfo> {
    const [r] = await this.db
      .insert(vaultItems)
      .values({ ownerId, title: input.title, site: input.site, username: input.username, passwordEncrypted: encryptSecret(input.password, this.key) })
      .returning();
    return this.info_(r!);
  }

  async update(ownerId: string, id: string, patch: UpdateVaultLoginRequest): Promise<VaultLoginInfo | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const [r] = await this.db
      .update(vaultItems)
      .set({
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.site !== undefined ? { site: patch.site } : {}),
        ...(patch.username !== undefined ? { username: patch.username } : {}),
        ...(patch.password !== undefined ? { passwordEncrypted: encryptSecret(patch.password, this.key) } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(vaultItems.id, id), eq(vaultItems.ownerId, ownerId)))
      .returning();
    return r ? this.info_(r) : null;
  }

  async delete(ownerId: string, id: string): Promise<boolean> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
    const rows = await this.db
      .delete(vaultItems)
      .where(and(eq(vaultItems.id, id), eq(vaultItems.ownerId, ownerId)))
      .returning({ id: vaultItems.id });
    return rows.length > 0;
  }
}

/** The vault as the hub uses it: access per bot (A-02), the usage log (A-04). */
export class VaultService {
  readonly provider: VaultProvider;

  constructor(private readonly app: AppContext) {
    this.provider = new DevVaultProvider(app.db, app.config.secretsKey);
  }

  private async accessFor(ownerId: string, loginIds: string[]): Promise<Map<string, VaultAccess[]>> {
    const out = new Map<string, VaultAccess[]>();
    if (!loginIds.length) return out;
    const rows = await this.app.db
      .select()
      .from(vaultAccess)
      .where(and(eq(vaultAccess.ownerId, ownerId), inArray(vaultAccess.loginId, loginIds)));
    for (const r of rows) {
      const list = out.get(r.loginId) ?? [];
      list.push({ botId: r.botId, requireApproval: r.requireApproval });
      out.set(r.loginId, list);
    }
    return out;
  }

  private view(info: VaultLoginInfo, access: VaultAccess[]): VaultLogin {
    return {
      id: info.id,
      title: info.title,
      site: info.site,
      username: info.username,
      access,
      createdAt: info.createdAt.toISOString(),
      updatedAt: info.updatedAt.toISOString(),
    };
  }

  async list(user: UserRow): Promise<VaultLogin[]> {
    const infos = await this.provider.list(user.id);
    const access = await this.accessFor(
      user.id,
      infos.map((i) => i.id),
    );
    return infos.map((i) => this.view(i, access.get(i.id) ?? []));
  }

  async getView(user: UserRow, id: string): Promise<VaultLogin> {
    const info = await this.provider.get(user.id, id);
    if (!info) throw notFound("Inloggningen");
    return this.view(info, (await this.accessFor(user.id, [id])).get(id) ?? []);
  }

  private writable(): Required<Pick<VaultProvider, "create" | "update" | "delete">> {
    const p = this.provider;
    if (!p.create || !p.update || !p.delete) throw badRequest("Valvet hanteras i lösenordshanteraren, inte här.");
    return { create: p.create.bind(p), update: p.update.bind(p), delete: p.delete.bind(p) };
  }

  async create(user: UserRow, input: CreateVaultLoginRequest): Promise<VaultLogin> {
    const info = await this.writable().create(user.id, input);
    await this.log(user, "vault.login_created", info.id, { site: info.site });
    if (input.access) await this.setAccess(user, info.id, input.access, false, false);
    return this.publish(user, await this.getView(user, info.id), "created");
  }

  async update(user: UserRow, id: string, patch: UpdateVaultLoginRequest): Promise<VaultLogin> {
    const info = await this.writable().update(user.id, id, patch);
    if (!info) throw notFound("Inloggningen");
    await this.log(user, "vault.login_updated", id, { fields: Object.keys(patch) });
    return this.publish(user, await this.getView(user, id), "updated");
  }

  async remove(user: UserRow, id: string): Promise<void> {
    if (!(await this.writable().delete(user.id, id))) throw notFound("Inloggningen");
    await this.app.db.delete(vaultAccess).where(and(eq(vaultAccess.ownerId, user.id), eq(vaultAccess.loginId, id)));
    await this.log(user, "vault.login_deleted", id, {});
    this.app.realtime.toUser(user.id, { type: "vault_login.deleted", loginId: id });
  }

  /** Realtime to the owner's sessions only. A VaultLogin never carries the password. */
  private publish(user: UserRow, login: VaultLogin, change: "created" | "updated" | "access_changed"): VaultLogin {
    this.app.realtime.toUser(user.id, { type: "vault_login.updated", login, change });
    return login;
  }

  async setAccess(user: UserRow, id: string, access: VaultAccess[], check = true, publish = true): Promise<VaultLogin> {
    if (check && !(await this.provider.get(user.id, id))) throw notFound("Inloggningen");
    const ids = [...new Set(access.map((a) => a.botId))];
    if (ids.length) {
      const own = await this.app.db
        .select({ id: bots.id })
        .from(bots)
        .where(and(inArray(bots.id, ids), eq(bots.ownerId, user.id)));
      if (own.length !== ids.length) throw badRequest("Du kan bara ge dina egna botar tillgång till dina inloggningar.");
    }
    await this.app.db.transaction(async (tx) => {
      await tx.delete(vaultAccess).where(and(eq(vaultAccess.ownerId, user.id), eq(vaultAccess.loginId, id)));
      const seen = new Set<string>();
      for (const a of access) {
        if (seen.has(a.botId)) continue;
        seen.add(a.botId);
        await tx.insert(vaultAccess).values({ ownerId: user.id, loginId: id, botId: a.botId, requireApproval: a.requireApproval });
      }
    });
    await this.log(user, "vault.access_changed", id, { bots: access.length });
    const view = await this.getView(user, id);
    return publish ? this.publish(user, view, "access_changed") : view;
  }

  /** Logins this bot may use on the page's site, with whether each use is asked. */
  async usableFor(botId: string, ownerId: string, url: string): Promise<(VaultLoginInfo & { requireApproval: boolean })[]> {
    const rows = await this.app.db
      .select()
      .from(vaultAccess)
      .where(and(eq(vaultAccess.ownerId, ownerId), eq(vaultAccess.botId, botId)));
    const out: (VaultLoginInfo & { requireApproval: boolean })[] = [];
    for (const r of rows) {
      const info = await this.provider.get(ownerId, r.loginId);
      if (info && siteMatches(url, info.site)) out.push({ ...info, requireApproval: r.requireApproval });
    }
    return out;
  }

  /** The bot's access to one login, or null. */
  async accessOf(botId: string, ownerId: string, loginId: string): Promise<{ info: VaultLoginInfo; requireApproval: boolean } | null> {
    const [r] = await this.app.db
      .select()
      .from(vaultAccess)
      .where(and(eq(vaultAccess.ownerId, ownerId), eq(vaultAccess.botId, botId), eq(vaultAccess.loginId, loginId)));
    if (!r) return null;
    const info = await this.provider.get(ownerId, loginId);
    return info ? { info, requireApproval: r.requireApproval } : null;
  }

  /** A-04: every use, with bot, site and time. */
  async logUse(input: {
    ownerId: string;
    botId: string;
    runId: string | null;
    loginId: string;
    loginTitle: string;
    domain: string;
    outcome: "filled" | "denied" | "refused";
  }): Promise<void> {
    const [row] = await this.app.db.insert(vaultUsage).values(input).returning();
    await logActivity(this.app.db, {
      actorType: "bot",
      actorId: input.botId,
      type: "vault.login_used",
      objectType: "vault_login",
      botId: input.botId,
      ownerId: input.ownerId,
      payload: { loginId: input.loginId, domain: input.domain, outcome: input.outcome, runId: input.runId },
    });
    if (row) this.app.realtime.toUser(input.ownerId, { type: "vault_login.used", usage: this.usageView(row) });
  }

  private usageView(r: typeof vaultUsage.$inferSelect): VaultUsage {
    return {
      id: r.id,
      loginId: r.loginId,
      loginTitle: r.loginTitle,
      botId: r.botId,
      runId: r.runId,
      domain: r.domain,
      outcome: r.outcome,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async usage(user: UserRow, loginId?: string): Promise<VaultUsage[]> {
    const rows = await this.app.db
      .select()
      .from(vaultUsage)
      .where(and(eq(vaultUsage.ownerId, user.id), loginId ? eq(vaultUsage.loginId, loginId) : undefined))
      .orderBy(desc(vaultUsage.createdAt))
      .limit(200);
    return rows.map((r) => this.usageView(r));
  }

  private async log(
    user: UserRow,
    type: "vault.login_created" | "vault.login_updated" | "vault.login_deleted" | "vault.access_changed",
    loginId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: user.id,
      type,
      objectType: "vault_login",
      ownerId: user.id,
      payload: { loginId, ...payload },
    });
  }
}
