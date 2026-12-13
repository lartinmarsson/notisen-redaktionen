import type { SaveSlackWorkspaceRequest, SlackInstallStatus, SlackWorkspace } from "@redaktionen/shared";
import { and, eq } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { slackApps, slackConnections, slackWorkspace } from "../db/schema.js";
import { decryptSecret, encryptSecret, randomToken, sha256 } from "../lib/crypto.js";
import { AppError } from "../lib/errors.js";
import { iso, isoOrNull } from "../lib/time.js";
import { logActivity } from "../services/activity.js";
import { loadBot } from "../services/bots.js";
import type { BotRow, UserRow } from "../services/serialize.js";
import { AUTH_ERRORS, SlackApi, SlackApiError } from "./api.js";
import type { SlackService } from "./service.js";

type WorkspaceRow = typeof slackWorkspace.$inferSelect;
type AppRow = typeof slackApps.$inferSelect;

/**
 * The bot scopes and bot events the bridge needs (service.ts, slack_read/slack_post; the same list as the manual
 * setup in the README). users:read.email lets the hub match people by e-mail.
 */
export const SLACK_BOT_SCOPES = [
  "app_mentions:read",
  "chat:write",
  "channels:history",
  "groups:history",
  "im:history",
  "im:read",
  "im:write",
  "channels:read",
  "groups:read",
  "users:read",
  "users:read.email",
];
export const SLACK_BOT_EVENTS = ["app_mention", "message.channels", "message.groups", "message.im"];

/** Rotate the configuration token when less than this is left (on use), and in the background when less than an hour. */
const ROTATE_ON_USE_MS = 10 * 60_000;
const ROTATE_AHEAD_MS = 60 * 60_000;
const STATE_TTL_MS = 30 * 60_000;
const WORKSPACE_ID = "default";

/** Rotation errors that mean the refresh token is spent or wrong: an admin has to enter a new pair. */
const REFRESH_REJECTED = new Set(["invalid_refresh_token", "invalid_auth", "token_revoked", "token_expired", "not_authed", "invalid_arguments"]);

function cut(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n - 1).trimEnd() + "…";
}

/** The Slack app manifest for a bot: its own name, Socket Mode, the bridge's scopes and events, DMs on. */
export function botManifest(bot: { name: string; label: string | null }, redirectUri: string): Record<string, unknown> {
  const name = cut(bot.name.trim() || "Bot", 35);
  return {
    display_information: {
      name,
      description: cut(bot.label?.trim() || `${bot.name} från Redaktionen`, 140),
    },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: cut(bot.name.trim() || "Bot", 80), always_online: true },
    },
    oauth_config: { redirect_urls: [redirectUri], scopes: { bot: SLACK_BOT_SCOPES } },
    settings: {
      event_subscriptions: { bot_events: SLACK_BOT_EVENTS },
      interactivity: { is_enabled: true },
      org_deploy_enabled: false,
      socket_mode_enabled: true,
      token_rotation_enabled: false,
    },
  };
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/**
 * "Anslut": puts a bot into Slack with one button. An admin stores the workspace's app configuration token once
 * (rotated by the hub); the owner's "Anslut" creates the bot's own Slack app from a manifest (apps.manifest.create,
 * with an app-level token for Socket Mode), sends the owner to Slack's "Allow" page (OAuth v2 for that app), and the
 * callback stores the bot token through the ordinary connection (SlackService.connect), which starts Socket Mode.
 * Only the bot's owner, in their own browser session, can do it; no bot tool reaches any of this (L-08).
 */
export class SlackAppSetup {
  private rotating: Promise<WorkspaceRow> | null = null;
  /** One "Anslut" at a time per bot (a double click must not create two apps). */
  private readonly perBot = new Map<string, Promise<unknown>>();

  constructor(
    private readonly app: AppContext,
    private readonly slack: SlackService,
  ) {}

  private get key(): Buffer {
    return this.app.config.secretsKey;
  }

  private api(token: string): SlackApi {
    return new SlackApi(this.app.config.slack, token);
  }

  private redirectUri(): string {
    return this.app.config.slack.oauthRedirectUri ?? `${this.app.config.webOrigin}/api/slack/oauth/callback`;
  }

  doneUrl(): string {
    return this.app.config.slack.doneUrl ?? `${this.app.config.webOrigin}/slack-klar`;
  }

  // ------------------------------------------------------------------ the workspace (admin)

  private async row(): Promise<WorkspaceRow | null> {
    const [row] = await this.app.db.select().from(slackWorkspace).where(eq(slackWorkspace.id, WORKSPACE_ID));
    return row ?? null;
  }

  private toWorkspace(r: WorkspaceRow): SlackWorkspace {
    return { teamId: r.teamId, teamName: r.teamName, expiresAt: isoOrNull(r.expiresAt), error: r.lastError, updatedAt: iso(r.updatedAt) };
  }

  async workspace(): Promise<SlackWorkspace | null> {
    const r = await this.row();
    return r ? this.toWorkspace(r) : null;
  }

  /** PUT /admin/slack/workspace: rotates once with the refresh token (that checks it with Slack) and stores the new pair. */
  async saveWorkspace(admin: UserRow, input: SaveSlackWorkspaceRequest): Promise<SlackWorkspace> {
    await this.rotating?.catch(() => undefined);
    let out;
    try {
      out = await this.callRotate(input.refreshToken);
    } catch (err) {
      const code = err instanceof SlackApiError ? err.code : "network";
      throw new AppError(
        400,
        "slack_workspace_failed",
        code === "network"
          ? "Slack gick inte att nå. Försök igen om en stund."
          : `Slack godkände inte förnyelsetoken (${code}). Skapa ett nytt token-par under api.slack.com/apps och klistra in båda.`,
      );
    }
    // The team's name, if the configuration token may ask (not needed for anything else).
    let teamName: string | null = null;
    try {
      teamName = (await this.api(out.token).authTest()).teamName;
    } catch {
      teamName = null;
    }
    const values = {
      configTokenEnc: encryptSecret(out.token, this.key),
      refreshTokenEnc: encryptSecret(out.refreshToken, this.key),
      expiresAt: out.expiresAt,
      teamId: out.teamId,
      teamName,
      slackUserId: out.userId,
      lastError: null,
      updatedBy: admin.id,
      updatedAt: new Date(),
    };
    const [row] = await this.app.db
      .insert(slackWorkspace)
      .values({ id: WORKSPACE_ID, ...values })
      .onConflictDoUpdate({ target: slackWorkspace.id, set: values })
      .returning();
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: admin.id,
      type: "slack.workspace_saved",
      objectType: "slack_workspace",
      payload: { teamId: out.teamId },
    });
    return this.toWorkspace(row!);
  }

  async removeWorkspace(admin: UserRow): Promise<void> {
    await this.rotating?.catch(() => undefined);
    await this.app.db.delete(slackWorkspace).where(eq(slackWorkspace.id, WORKSPACE_ID));
    await logActivity(this.app.db, { actorType: "user", actorId: admin.id, type: "slack.workspace_removed", objectType: "slack_workspace" });
  }

  private async callRotate(refreshToken: string): Promise<{ token: string; refreshToken: string; expiresAt: Date | null; teamId: string | null; userId: string | null }> {
    const r = await this.api("").call("tooling.tokens.rotate", { refresh_token: refreshToken });
    const token = str(r.token);
    const next = str(r.refresh_token);
    if (!token || !next) throw new SlackApiError("bad_response", "Slack gav inget nytt token-par.");
    const exp = typeof r.exp === "number" ? r.exp : Number(r.exp);
    return { token, refreshToken: next, expiresAt: Number.isFinite(exp) && exp > 0 ? new Date(exp * 1000) : null, teamId: str(r.team_id), userId: str(r.user_id) };
  }

  /**
   * Rotates the configuration token (one rotation at a time). The new pair is stored before anything uses it: the
   * old refresh token is spent the moment Slack answers. A rejected refresh token is recorded on the workspace.
   */
  rotate(dueWithinMs?: number): Promise<WorkspaceRow> {
    if (!this.rotating) {
      this.rotating = this.rotateOnce(dueWithinMs).finally(() => {
        this.rotating = null;
      });
    }
    return this.rotating;
  }

  private async rotateOnce(dueWithinMs?: number): Promise<WorkspaceRow> {
    const row = await this.row();
    if (!row) throw new AppError(409, "slack_workspace_failed", "Ingen Slack-arbetsyta är kopplad. Be en admin lägga in den under Inställningar → Admin.");
    // Rotated by someone else just before: the stored pair is fresh, nothing to do.
    if (dueWithinMs !== undefined && row.expiresAt && row.expiresAt.getTime() - Date.now() > dueWithinMs) return row;
    let out;
    try {
      out = await this.callRotate(decryptSecret(row.refreshTokenEnc, this.key));
    } catch (err) {
      const code = err instanceof SlackApiError ? err.code : "network";
      if (REFRESH_REJECTED.has(code)) {
        const reason = `Slack godkände inte förnyelsen (${code}). En admin behöver lägga in ett nytt token-par.`;
        await this.app.db.update(slackWorkspace).set({ lastError: reason, updatedAt: new Date() }).where(eq(slackWorkspace.id, WORKSPACE_ID));
        throw new AppError(409, "slack_workspace_failed", reason);
      }
      throw new AppError(502, "slack_workspace_failed", code === "network" ? "Slack gick inte att nå. Försök igen om en stund." : `Slack svarade med ett fel (${code}).`);
    }
    const [updated] = await this.app.db
      .update(slackWorkspace)
      .set({
        configTokenEnc: encryptSecret(out.token, this.key),
        refreshTokenEnc: encryptSecret(out.refreshToken, this.key),
        expiresAt: out.expiresAt,
        ...(out.teamId ? { teamId: out.teamId } : {}),
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(slackWorkspace.id, WORKSPACE_ID))
      .returning();
    if (!updated) throw new AppError(409, "slack_workspace_failed", "Slack-arbetsytan togs bort under tiden.");
    return updated;
  }

  /** A configuration token that is valid for a while yet (rotated first when it is about to expire). */
  private async configToken(): Promise<{ token: string; row: WorkspaceRow }> {
    await this.rotating?.catch(() => undefined);
    let row = await this.row();
    if (!row) throw new AppError(409, "slack_workspace_failed", "Ingen Slack-arbetsyta är kopplad. Be en admin lägga in den under Inställningar → Admin.");
    if (row.lastError) throw new AppError(409, "slack_workspace_failed", row.lastError);
    if (!row.expiresAt || row.expiresAt.getTime() - Date.now() < ROTATE_ON_USE_MS) row = await this.rotate(ROTATE_ON_USE_MS);
    return { token: decryptSecret(row.configTokenEnc, this.key), row };
  }

  /** The scheduler (every minute): keeps the token fresh so it never lapses between uses. Never throws. */
  async maintain(): Promise<void> {
    try {
      const row = await this.row();
      if (!row || row.lastError) return;
      if (row.expiresAt && row.expiresAt.getTime() - Date.now() > ROTATE_AHEAD_MS) return;
      await this.rotate(ROTATE_AHEAD_MS);
    } catch (err) {
      console.error(`slack workspace token rotation failed: ${(err as Error).message}`);
    }
  }

  // ------------------------------------------------------------------ per bot (owner only)

  private async appRow(botId: string): Promise<AppRow | null> {
    const [row] = await this.app.db.select().from(slackApps).where(eq(slackApps.botId, botId));
    return row ?? null;
  }

  async status(bot: BotRow): Promise<SlackInstallStatus> {
    const ws = await this.row();
    const a = await this.appRow(bot.id);
    const [conn] = await this.app.db.select({ id: slackConnections.id }).from(slackConnections).where(eq(slackConnections.botId, bot.id));
    return {
      available: !!ws && !ws.lastError,
      teamName: ws?.teamName ?? null,
      appId: a?.appId ?? null,
      installed: !!a?.installedAt && !!conn,
    };
  }

  private serial<T>(botId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.perBot.get(botId) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    const tail = run.catch(() => undefined);
    this.perBot.set(botId, tail);
    void tail.then(() => {
      if (this.perBot.get(botId) === tail) this.perBot.delete(botId);
    });
    return run;
  }

  /**
   * POST /bots/:id/slack/install: the bot's app (created now, or the one made before) and Slack's "Allow" page for it.
   * The state is single use, expires, and only counts for this owner in this browser session.
   */
  begin(user: UserRow, bot: BotRow, sessionToken: string): Promise<string> {
    return this.serial(bot.id, async () => {
      if (bot.ownerId !== user.id) throw new AppError(403, "forbidden", "Bara botens ägare kan ansluta den till Slack.");
      let a = await this.appRow(bot.id);
      const ws = await this.row();
      // A workspace changed since the app was made: the old app is in the other workspace; make a new one.
      if (a && ws?.teamId && a.teamId && a.teamId !== ws.teamId) {
        await this.app.db.delete(slackApps).where(eq(slackApps.id, a.id));
        a = null;
      }
      if (!a) a = await this.createApp(user, bot);
      const state = randomToken(32);
      await this.app.db
        .update(slackApps)
        .set({
          stateHash: sha256(state),
          stateUserId: user.id,
          stateSessionHash: sha256(sessionToken),
          stateExpiresAt: new Date(Date.now() + STATE_TTL_MS),
          updatedAt: new Date(),
        })
        .where(eq(slackApps.id, a.id));
      const url = new URL(a.authorizeUrl);
      url.searchParams.set("client_id", a.clientId);
      if (!url.searchParams.get("scope")) url.searchParams.set("scope", SLACK_BOT_SCOPES.join(","));
      url.searchParams.set("redirect_uri", a.redirectUri);
      url.searchParams.set("state", state);
      return url.toString();
    });
  }

  private async createApp(user: UserRow, bot: BotRow): Promise<AppRow> {
    const { token, row: ws } = await this.configToken();
    const redirectUri = this.redirectUri();
    let r;
    try {
      r = await this.api(token).call("apps.manifest.create", { manifest: JSON.stringify(botManifest(bot, redirectUri)), generate_app_token: true });
    } catch (err) {
      const code = err instanceof SlackApiError ? err.code : "network";
      if (AUTH_ERRORS.has(code)) {
        // The stored token no longer works: rotate next time.
        await this.app.db.update(slackWorkspace).set({ expiresAt: null }).where(eq(slackWorkspace.id, WORKSPACE_ID));
      }
      const detail = err instanceof SlackApiError && err.message !== err.code ? `: ${err.message}` : "";
      throw new AppError(
        502,
        "slack_workspace_failed",
        code === "network"
          ? "Slack gick inte att nå. Försök igen om en stund."
          : code === "ratelimited"
            ? "Slack tillåter bara att en app skapas i minuten. Försök igen om en minut."
            : `Slack kunde inte skapa appen (${code}${detail}).`,
      );
    }
    const creds = (r.credentials ?? {}) as Record<string, unknown>;
    const appId = str(r.app_id);
    const clientId = str(creds.client_id);
    const clientSecret = str(creds.client_secret);
    const appToken = str(r.app_token);
    const authorizeUrl = str(r.oauth_authorize_url) ?? `${this.app.config.slack.apiBase.replace(/\/api$/, "")}/oauth/v2/authorize`;
    if (!appId || !clientId || !clientSecret || !appToken) {
      throw new AppError(502, "slack_workspace_failed", "Slack skapade appen men skickade inte alla uppgifter som behövs. Ta bort appen i Slack och försök igen.");
    }
    const [row] = await this.app.db
      .insert(slackApps)
      .values({
        botId: bot.id,
        appId,
        teamId: ws.teamId,
        clientId,
        clientSecretEnc: encryptSecret(clientSecret, this.key),
        appTokenEnc: encryptSecret(appToken, this.key),
        authorizeUrl,
        redirectUri,
        createdBy: user.id,
      })
      .onConflictDoUpdate({
        target: slackApps.botId,
        set: {
          appId,
          teamId: ws.teamId,
          clientId,
          clientSecretEnc: encryptSecret(clientSecret, this.key),
          appTokenEnc: encryptSecret(appToken, this.key),
          authorizeUrl,
          redirectUri,
          installedAt: null,
          createdBy: user.id,
          updatedAt: new Date(),
        },
      })
      .returning();
    await logActivity(this.app.db, {
      actorType: "user",
      actorId: user.id,
      type: "slack.app_created",
      objectType: "bot",
      objectId: bot.id,
      botId: bot.id,
      ownerId: bot.ownerId,
      payload: { appId, teamId: ws.teamId },
    });
    return row!;
  }

  /**
   * GET /slack/oauth/callback: Slack's redirect after "Allow". Checks the state (single use, this owner, this session),
   * exchanges the code for the bot token (oauth.v2.access with the bot's own app) and connects the bot.
   */
  async finish(
    q: { state?: string; code?: string; error?: string },
    user: UserRow | null,
    sessionToken: string | undefined,
  ): Promise<{ ok: boolean; botId: string | null; reason: string | null }> {
    if (!q.state) return { ok: false, botId: null, reason: "missing_state" };
    const hash = sha256(q.state);
    const [a] = await this.app.db.select().from(slackApps).where(eq(slackApps.stateHash, hash));
    if (!a) return { ok: false, botId: null, reason: "invalid_state" };
    // Single use: claim it (a second request with the same state finds nothing).
    const claimed = await this.app.db
      .update(slackApps)
      .set({ stateHash: null, stateUserId: null, stateSessionHash: null, stateExpiresAt: null, updatedAt: new Date() })
      .where(and(eq(slackApps.id, a.id), eq(slackApps.stateHash, hash)))
      .returning({ id: slackApps.id });
    if (claimed.length === 0) return { ok: false, botId: null, reason: "invalid_state" };
    if (!a.stateExpiresAt || a.stateExpiresAt.getTime() < Date.now()) return { ok: false, botId: a.botId, reason: "expired" };
    if (!user || !sessionToken || user.id !== a.stateUserId || sha256(sessionToken) !== a.stateSessionHash) {
      return { ok: false, botId: a.botId, reason: "wrong_session" };
    }
    if (q.error || !q.code) return { ok: false, botId: a.botId, reason: q.error === "access_denied" ? "denied" : "slack_error" };
    const code = q.code;
    return this.serial(a.botId, async () => {
      let bot: BotRow;
      try {
        bot = await loadBot(this.app.db, a.botId);
      } catch {
        return { ok: false, botId: a.botId, reason: "not_owner" };
      }
      // The owner when the callback lands (the bot may have moved to someone else meanwhile).
      if (bot.ownerId !== user.id) return { ok: false, botId: bot.id, reason: "not_owner" };
      let botToken: string;
      try {
        const r = await this.api("").call("oauth.v2.access", {
          client_id: a.clientId,
          client_secret: decryptSecret(a.clientSecretEnc, this.key),
          code,
          redirect_uri: a.redirectUri,
        });
        const t = str(r.access_token);
        if (!t || !t.startsWith("xoxb-")) return { ok: false, botId: bot.id, reason: "no_bot_token" };
        botToken = t;
      } catch (err) {
        console.error(`slack oauth exchange failed for bot ${bot.id}: ${err instanceof SlackApiError ? err.code : (err as Error).message}`);
        return { ok: false, botId: bot.id, reason: "exchange_failed" };
      }
      try {
        await this.slack.connect(user, bot, { appToken: decryptSecret(a.appTokenEnc, this.key), botToken });
      } catch (err) {
        console.error(`slack connect after install failed for bot ${bot.id}: ${(err as Error).message}`);
        return { ok: false, botId: bot.id, reason: err instanceof AppError && err.code === "slack_app_in_use" ? "app_in_use" : "connect_failed" };
      }
      await this.app.db.update(slackApps).set({ installedAt: new Date(), updatedAt: new Date() }).where(eq(slackApps.id, a.id));
      await logActivity(this.app.db, {
        actorType: "user",
        actorId: user.id,
        type: "slack.app_installed",
        objectType: "bot",
        objectId: bot.id,
        botId: bot.id,
        ownerId: bot.ownerId,
        payload: { appId: a.appId },
      });
      return { ok: true, botId: bot.id, reason: null };
    });
  }

  /**
   * "Koppla från" (after the connection is gone): deletes the bot's Slack app in Slack (apps.manifest.delete with the
   * workspace token) and forgets it. Best effort: returns false when the app could not be deleted in Slack.
   */
  async deleteApp(botId: string): Promise<boolean> {
    const a = await this.appRow(botId);
    if (!a) return true;
    let deleted = false;
    try {
      const { token } = await this.configToken();
      await this.api(token).call("apps.manifest.delete", { app_id: a.appId });
      deleted = true;
    } catch (err) {
      // app_not_found and the like: nothing left to delete.
      deleted = err instanceof SlackApiError && (err.code === "app_not_found" || err.code === "invalid_app_id" || err.code === "invalid_app");
      if (!deleted) console.error(`slack app ${a.appId} could not be deleted: ${(err as Error).message}`);
    }
    await this.app.db.delete(slackApps).where(eq(slackApps.id, a.id));
    return deleted;
  }
}
