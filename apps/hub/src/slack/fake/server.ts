import { randomBytes } from "node:crypto";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";

/**
 * M6 step B: a fake Slack for development, the hub's tests and the app's end-to-end tests. Nothing in
 * it talks to the real Slack. It serves:
 *
 * - the Web API methods the bridge uses, under /api/:method (auth.test, apps.connections.open,
 *   chat.postMessage, chat.update, chat.postEphemeral, conversations.replies, conversations.open,
 *   conversations.info, users.info, users.list; for slack_read conversations.list and conversations.history, which
 *   answer missing_scope like Slack), with Slack's answers ({ ok, error }), rate limits (429 +
 *   Retry-After) and the x-oauth-scopes header;
 * - Socket Mode at /socket/:appId (hello, events_api and interactive envelopes, acks, disconnect);
 * - "Anslut": app configuration tokens (tooling.tokens.rotate), apps.manifest.create / apps.manifest.delete, the
 *   OAuth "Allow" page at /oauth/v2/authorize (allows at once and redirects back) and oauth.v2.access;
 * - control endpoints under /_fake/* to set up a workspace and act as people in it (see README:
 *   "Fejk-Slack").
 *
 * Start it with startFakeSlack({ port }) or `pnpm --filter hub fake-slack` (FAKE_SLACK_PORT, default 4010).
 * The hub uses it when SLACK_API_BASE=http://127.0.0.1:4010/api.
 */

export interface FakeApp {
  appId: string;
  name: string;
  appToken: string;
  botToken: string;
  botUserId: string;
  botId: string;
  scopes: string[];
  revoked: boolean;
  /** "Anslut": made from a manifest; its bot token works only after the OAuth install. */
  clientId: string;
  clientSecret: string;
  installed: boolean;
  redirectUrls: string[];
  manifest: Record<string, unknown> | null;
}

/** An app configuration token (per user and workspace), with the refresh token that rotates it. */
export interface FakeConfigToken {
  token: string;
  refreshToken: string;
  expiresAt: number;
  userId: string;
}

export interface FakeUser {
  id: string;
  name: string;
  email: string | null;
  isBot: boolean;
  botId: string | null;
  /** Step D: the user's workspace (default the fake's own), and Slack's flags for who is a full member. */
  teamId: string;
  deleted: boolean;
  /** A guest: multi-channel (is_restricted) or single-channel (is_ultra_restricted). */
  restricted: boolean;
  ultraRestricted: boolean;
  /** Someone from another organisation in a shared channel (Slack Connect). */
  stranger: boolean;
}

export interface FakeUserInput {
  name: string;
  email?: string | null;
  teamId?: string;
  deleted?: boolean;
  restricted?: boolean;
  ultraRestricted?: boolean;
  stranger?: boolean;
}

export interface FakeChannel {
  id: string;
  name: string | null;
  isIm: boolean;
  members: Set<string>;
  topic: string | null;
}

export interface FakeMessage {
  channel: string;
  ts: string;
  threadTs: string | null;
  user: string | null;
  botId: string | null;
  text: string;
  blocks: unknown[] | null;
  edited: boolean;
}

export interface FakeEphemeral {
  channel: string;
  user: string;
  text: string;
  threadTs: string | null;
  fromUser: string;
}

interface Socket {
  send(data: string): void;
  close(): void;
  readyState: number;
}

const TEAM = { id: "T0FAKE01", name: "Fejk-Slack" };

/** A user as Slack's users.info / users.lookupByEmail give it (without the profile). */
function userJson(u: FakeUser): Record<string, unknown> {
  return {
    id: u.id,
    team_id: u.teamId,
    name: u.name.toLowerCase().replace(/\s+/g, "."),
    real_name: u.name,
    is_bot: u.isBot,
    deleted: u.deleted,
    is_restricted: u.restricted,
    is_ultra_restricted: u.ultraRestricted,
    ...(u.stranger ? { is_stranger: true } : {}),
  };
}
const DEFAULT_SCOPES = [
  "app_mentions:read",
  "channels:history",
  "groups:history",
  "im:history",
  "im:write",
  "chat:write",
  "users:read",
  "users:read.email",
  "channels:read",
  "groups:read",
  "im:read",
];

function id(prefix: string): string {
  return prefix + randomBytes(5).toString("hex").toUpperCase().slice(0, 9);
}

export class FakeSlackState {
  apps = new Map<string, FakeApp>();
  users = new Map<string, FakeUser>();
  channels = new Map<string, FakeChannel>();
  messages: FakeMessage[] = [];
  ephemerals: FakeEphemeral[] = [];
  /** method → how many of the next calls answer 429 (and with which Retry-After). */
  rateLimits = new Map<string, { count: number; retryAfter: number }>();
  /** Every Web API call (method and app), for tests. */
  calls: { method: string; appId: string | null }[] = [];
  /** envelope_id → acknowledged. */
  acks = new Set<string>();
  sockets = new Map<string, Set<Socket>>();
  /** Valid configuration tokens (token → entry) and unspent refresh tokens (refresh token → entry). */
  configTokens = new Map<string, FakeConfigToken>();
  refreshTokens = new Map<string, FakeConfigToken>();
  /** OAuth codes waiting for oauth.v2.access (code → app id and redirect). */
  codes = new Map<string, { appId: string; redirectUri: string }>();
  /** The next "Allow" page answers like a person pressing Cancel. */
  denyNextAuthorize = false;
  private clock = 1_700_000_000;
  private seq = 0;

  reset(): void {
    for (const set of this.sockets.values()) for (const s of set) s.close();
    this.apps.clear();
    this.users.clear();
    this.channels.clear();
    this.messages = [];
    this.ephemerals = [];
    this.rateLimits.clear();
    this.calls = [];
    this.acks.clear();
    this.sockets.clear();
    this.configTokens.clear();
    this.refreshTokens.clear();
    this.codes.clear();
    this.denyNextAuthorize = false;
  }

  /** A configuration token pair as api.slack.com/apps gives it (lives 12 hours unless told otherwise). */
  createConfigToken(input: { ttlSeconds?: number } = {}): FakeConfigToken {
    const entry: FakeConfigToken = {
      token: `xoxe.xoxp-1-${randomBytes(10).toString("hex")}`,
      refreshToken: `xoxe-1-${randomBytes(10).toString("hex")}`,
      expiresAt: Math.floor(Date.now() / 1000) + (input.ttlSeconds ?? 12 * 3600),
      userId: "U0ADMIN01",
    };
    this.configTokens.set(entry.token, entry);
    this.refreshTokens.set(entry.refreshToken, entry);
    return entry;
  }

  /** tooling.tokens.rotate: spends the refresh token, gives a new pair (the old access token stops working). */
  rotate(refreshToken: string): FakeConfigToken | null {
    const old = this.refreshTokens.get(refreshToken);
    if (!old) return null;
    this.refreshTokens.delete(refreshToken);
    this.configTokens.delete(old.token);
    return this.createConfigToken();
  }

  configToken(token: string): FakeConfigToken | null {
    const e = this.configTokens.get(token);
    if (!e) return null;
    return e.expiresAt * 1000 > Date.now() ? e : null;
  }

  nextTs(): string {
    this.seq++;
    return `${this.clock + this.seq}.${String(this.seq).padStart(6, "0")}`;
  }

  createApp(input: { name: string; scopes?: string[] }): FakeApp {
    const appId = id("A");
    const botUserId = id("U");
    const app: FakeApp = {
      appId,
      name: input.name,
      appToken: `xapp-1-${appId}-${randomBytes(8).toString("hex")}`,
      botToken: `xoxb-${appId}-${randomBytes(8).toString("hex")}`,
      botUserId,
      botId: id("B"),
      scopes: input.scopes ?? DEFAULT_SCOPES,
      revoked: false,
      clientId: `${Math.floor(Math.random() * 1e12)}.${Math.floor(Math.random() * 1e12)}`,
      clientSecret: randomBytes(16).toString("hex"),
      installed: true,
      redirectUrls: [],
      manifest: null,
    };
    this.apps.set(appId, app);
    this.users.set(botUserId, {
      id: botUserId,
      name: input.name,
      email: null,
      isBot: true,
      botId: app.botId,
      teamId: TEAM.id,
      deleted: false,
      restricted: false,
      ultraRestricted: false,
      stranger: false,
    });
    return app;
  }

  createUser(input: FakeUserInput): FakeUser {
    const u: FakeUser = {
      id: id("U"),
      name: input.name,
      email: input.email ?? null,
      isBot: false,
      botId: null,
      teamId: input.teamId ?? TEAM.id,
      deleted: input.deleted ?? false,
      restricted: input.restricted ?? false,
      ultraRestricted: input.ultraRestricted ?? false,
      stranger: input.stranger ?? false,
    };
    this.users.set(u.id, u);
    return u;
  }

  createChannel(input: { name: string; members?: string[]; private?: boolean; topic?: string }): FakeChannel {
    const ch: FakeChannel = {
      id: id(input.private ? "G" : "C"),
      name: input.name.replace(/^#/, ""),
      isIm: false,
      members: new Set(input.members ?? []),
      topic: input.topic ?? null,
    };
    this.channels.set(ch.id, ch);
    return ch;
  }

  /** The DM between a person and an app's bot user. */
  dm(userId: string, botUserId: string): FakeChannel {
    for (const ch of this.channels.values()) {
      if (ch.isIm && ch.members.has(userId) && ch.members.has(botUserId) && ch.members.size === 2) return ch;
    }
    const ch: FakeChannel = { id: id("D"), name: null, isIm: true, members: new Set([userId, botUserId]), topic: null };
    this.channels.set(ch.id, ch);
    return ch;
  }

  appByToken(token: string): { app: FakeApp; kind: "app" | "bot" } | null {
    for (const app of this.apps.values()) {
      if (app.appToken === token) return { app, kind: "app" };
      // A bot token exists only once the app is installed.
      if (app.botToken === token && app.installed) return { app, kind: "bot" };
    }
    return null;
  }

  appByBotUser(userId: string): FakeApp | null {
    for (const app of this.apps.values()) if (app.botUserId === userId) return app;
    return null;
  }

  /** Stores a message and sends the events Slack would send to the apps in the channel. */
  post(input: {
    channel: string;
    user: string;
    text: string;
    threadTs?: string | null;
    blocks?: unknown[] | null;
    deliverTwice?: boolean;
  }): FakeMessage {
    const ch = this.channels.get(input.channel);
    if (!ch) throw new Error("channel_not_found");
    const poster = this.users.get(input.user);
    const msg: FakeMessage = {
      channel: ch.id,
      ts: this.nextTs(),
      threadTs: input.threadTs ?? null,
      user: input.user,
      botId: poster?.botId ?? null,
      text: input.text,
      blocks: input.blocks ?? null,
      edited: false,
    };
    this.messages.push(msg);
    const event: Record<string, unknown> = {
      type: "message",
      channel: ch.id,
      channel_type: ch.isIm ? "im" : ch.id.startsWith("G") ? "group" : "channel",
      user: msg.user,
      text: msg.text,
      ts: msg.ts,
      event_ts: msg.ts,
      ...(msg.threadTs ? { thread_ts: msg.threadTs } : {}),
      ...(msg.botId ? { bot_id: msg.botId, subtype: undefined } : {}),
    };
    const mentioned = new Set([...msg.text.matchAll(/<@([UW][A-Z0-9]+)>/g)].map((m) => m[1]!));
    for (const app of this.apps.values()) {
      if (!ch.members.has(app.botUserId)) continue;
      const times = input.deliverTwice ? 2 : 1;
      for (let i = 0; i < times; i++) {
        this.deliverEvent(app, event);
        if (mentioned.has(app.botUserId) && !ch.isIm) this.deliverEvent(app, { ...event, type: "app_mention" });
      }
    }
    return msg;
  }

  deliverEvent(app: FakeApp, event: Record<string, unknown>): string {
    const envelopeId = randomBytes(8).toString("hex");
    this.send(app.appId, {
      type: "events_api",
      envelope_id: envelopeId,
      accepts_response_payload: false,
      payload: {
        token: "fake",
        team_id: TEAM.id,
        api_app_id: app.appId,
        type: "event_callback",
        event_id: `Ev${randomBytes(5).toString("hex").toUpperCase()}`,
        event_time: Math.floor(Date.now() / 1000),
        event,
      },
    });
    return envelopeId;
  }

  /** A person presses a button on a message the app posted. */
  press(input: { user: string; channel: string; ts: string; actionId: string; value: string; twice?: boolean }): void {
    const msg = this.messages.find((m) => m.channel === input.channel && m.ts === input.ts);
    if (!msg) throw new Error("message_not_found");
    const app = msg.user ? this.appByBotUser(msg.user) : null;
    if (!app) throw new Error("not_an_app_message");
    const payload = {
      type: "block_actions",
      team: { id: TEAM.id, domain: "fejk" },
      user: { id: input.user, name: this.users.get(input.user)?.name ?? input.user },
      api_app_id: app.appId,
      container: { type: "message", message_ts: msg.ts, channel_id: msg.channel, is_ephemeral: false },
      channel: { id: msg.channel },
      message: { ts: msg.ts, text: msg.text, blocks: msg.blocks ?? [] },
      trigger_id: randomBytes(6).toString("hex"),
      actions: [{ type: "button", action_id: input.actionId, value: input.value, block_id: "fake", action_ts: this.nextTs() }],
    };
    for (let i = 0; i < (input.twice ? 2 : 1); i++) {
      this.send(app.appId, { type: "interactive", envelope_id: randomBytes(8).toString("hex"), accepts_response_payload: false, payload });
    }
  }

  send(appId: string, envelope: Record<string, unknown>): void {
    const set = this.sockets.get(appId);
    if (!set) return;
    const data = JSON.stringify(envelope);
    for (const s of set) if (s.readyState === 1 && !this.muted.has(s)) s.send(data);
  }

  /** Sockets that silently lose everything sent to them but stay open: a half-open TCP drop. */
  readonly muted = new WeakSet<Socket>();

  /** The app's open Socket Mode connections go silent (nothing reaches them, nothing closes). */
  mute(appId: string): void {
    for (const s of this.sockets.get(appId) ?? []) this.muted.add(s);
  }

  /** Closes an app's Socket Mode connections (refresh: Slack's own "disconnect" first). */
  disconnect(appId: string, refresh = false): void {
    for (const s of this.sockets.get(appId) ?? []) {
      if (refresh) s.send(JSON.stringify({ type: "disconnect", reason: "refresh_requested" }));
      s.close();
    }
  }

  connectedCount(appId: string): number {
    return [...(this.sockets.get(appId) ?? [])].filter((s) => s.readyState === 1).length;
  }
}

export interface FakeSlack {
  state: FakeSlackState;
  /** e.g. http://127.0.0.1:4010 */
  url: string;
  /** The Web API base to give the hub (SLACK_API_BASE). */
  apiBase: string;
  close(): Promise<void>;
  server: FastifyInstance;
}

function formBody(body: unknown): Record<string, string> {
  if (!body) return {};
  if (typeof body === "string") return Object.fromEntries(new URLSearchParams(body));
  return Object.fromEntries(Object.entries(body as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
}

function parseBlocks(v: string | undefined): unknown[] | null {
  if (!v) return null;
  try {
    const out = JSON.parse(v) as unknown;
    return Array.isArray(out) ? out : null;
  } catch {
    return null;
  }
}

function view(m: FakeMessage) {
  return {
    channel: m.channel,
    ts: m.ts,
    thread_ts: m.threadTs ?? undefined,
    user: m.user,
    bot_id: m.botId ?? undefined,
    text: m.text,
    blocks: m.blocks ?? undefined,
    edited: m.edited || undefined,
  };
}

export async function startFakeSlack(opts: { port?: number; host?: string; logger?: boolean } = {}): Promise<FakeSlack> {
  const state = new FakeSlackState();
  const server = Fastify({ logger: opts.logger ?? false });
  server.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => done(null, body));
  await server.register(websocket);

  // ------------------------------------------------------------------ Socket Mode
  server.get<{ Params: { appId: string } }>("/socket/:appId", { websocket: true }, (socket, req) => {
    const app = state.apps.get(req.params.appId);
    if (!app || app.revoked) {
      socket.close();
      return;
    }
    let set = state.sockets.get(app.appId);
    if (!set) state.sockets.set(app.appId, (set = new Set()));
    set.add(socket);
    socket.on("message", (data: Buffer) => {
      try {
        const msg = JSON.parse(data.toString()) as { envelope_id?: string };
        if (msg.envelope_id) state.acks.add(msg.envelope_id);
      } catch {
        // ignore
      }
    });
    socket.on("close", () => set.delete(socket));
    socket.send(JSON.stringify({ type: "hello", num_connections: set.size, debug_info: { host: "fake" } }));
  });

  // ------------------------------------------------------------------ "Anslut": Slack's "Allow" page
  // The real page asks the person; this one allows at once (or, after /_fake/oauth/deny-next, cancels).
  server.get<{ Querystring: { client_id?: string; scope?: string; redirect_uri?: string; state?: string } }>(
    "/oauth/v2/authorize",
    async (req, reply) => {
      const q = req.query;
      const app = [...state.apps.values()].find((a) => a.clientId === q.client_id);
      if (!app) return reply.code(400).type("text/plain").send("invalid_client_id");
      const redirect = q.redirect_uri ?? app.redirectUrls[0];
      if (!redirect || !app.redirectUrls.includes(redirect)) return reply.code(400).type("text/plain").send("bad_redirect_uri");
      const target = new URL(redirect);
      if (q.state) target.searchParams.set("state", q.state);
      if (state.denyNextAuthorize) {
        state.denyNextAuthorize = false;
        target.searchParams.set("error", "access_denied");
      } else {
        const code = randomBytes(12).toString("hex");
        state.codes.set(code, { appId: app.appId, redirectUri: redirect });
        target.searchParams.set("code", code);
      }
      return reply.redirect(target.toString(), 302);
    },
  );

  // ------------------------------------------------------------------ the Web API
  server.post<{ Params: { method: string } }>("/api/:method", async (req, reply) => {
    const method = req.params.method;
    const auth = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    const found = state.appByToken(auth);
    state.calls.push({ method, appId: found?.app.appId ?? null });
    const limit = state.rateLimits.get(method);
    if (limit && limit.count > 0) {
      limit.count--;
      return reply.code(429).header("retry-after", String(limit.retryAfter)).send({ ok: false, error: "ratelimited" });
    }
    {
      // Methods that take their credentials as arguments, and those that take a configuration token.
      const args = formBody(req.body);
      const host = req.headers.host ?? "127.0.0.1";
      if (method === "tooling.tokens.rotate") {
        const next = state.rotate(args.refresh_token ?? "");
        if (!next) return { ok: false, error: "invalid_refresh_token" };
        return {
          ok: true,
          token: next.token,
          refresh_token: next.refreshToken,
          team_id: TEAM.id,
          user_id: next.userId,
          iat: Math.floor(Date.now() / 1000),
          exp: next.expiresAt,
        };
      }
      if (method === "oauth.v2.access") {
        const pending = state.codes.get(args.code ?? "");
        if (!pending) return { ok: false, error: "invalid_code" };
        const app = state.apps.get(pending.appId);
        if (!app || app.clientId !== args.client_id) return { ok: false, error: "invalid_client_id" };
        if (app.clientSecret !== args.client_secret) return { ok: false, error: "bad_client_secret" };
        if ((args.redirect_uri ?? pending.redirectUri) !== pending.redirectUri) return { ok: false, error: "bad_redirect_uri" };
        state.codes.delete(args.code ?? "");
        app.installed = true;
        return {
          ok: true,
          access_token: app.botToken,
          token_type: "bot",
          scope: app.scopes.join(","),
          bot_user_id: app.botUserId,
          app_id: app.appId,
          team: { id: TEAM.id, name: TEAM.name },
          authed_user: { id: "U0ADMIN01" },
        };
      }
      if (method === "apps.manifest.create" || method === "apps.manifest.delete") {
        if (!auth) return { ok: false, error: "not_authed" };
        if (!state.configToken(auth)) return { ok: false, error: state.configTokens.has(auth) ? "token_expired" : "invalid_auth" };
        if (method === "apps.manifest.delete") {
          const app = state.apps.get(args.app_id ?? "");
          if (!app) return { ok: false, error: "app_not_found" };
          app.revoked = true;
          state.disconnect(app.appId);
          state.apps.delete(app.appId);
          return { ok: true };
        }
        let manifest: Record<string, any>;
        try {
          manifest = JSON.parse(args.manifest ?? "") as Record<string, any>;
        } catch {
          return { ok: false, error: "invalid_manifest", errors: [{ message: "not JSON", pointer: "/" }] };
        }
        const name = manifest.display_information?.name;
        if (typeof name !== "string" || !name || name.length > 35) {
          return { ok: false, error: "invalid_manifest", errors: [{ message: "must be 1–35 characters", pointer: "/display_information/name" }] };
        }
        const generate = args.generate_app_token === "true" || args.generate_app_token === "1";
        if (generate && manifest.settings?.socket_mode_enabled !== true) return { ok: false, error: "socket_mode_not_enabled" };
        const scopes: string[] = Array.isArray(manifest.oauth_config?.scopes?.bot) ? manifest.oauth_config.scopes.bot : [];
        const app = state.createApp({ name: manifest.features?.bot_user?.display_name ?? name, scopes });
        app.installed = false;
        app.manifest = manifest;
        app.redirectUrls = Array.isArray(manifest.oauth_config?.redirect_urls) ? manifest.oauth_config.redirect_urls : [];
        const authorize = new URL(`http://${host}/oauth/v2/authorize`);
        authorize.searchParams.set("client_id", app.clientId);
        authorize.searchParams.set("scope", scopes.join(","));
        return {
          ok: true,
          app_id: app.appId,
          credentials: { client_id: app.clientId, client_secret: app.clientSecret, verification_token: "fake", signing_secret: "fake" },
          oauth_authorize_url: authorize.toString(),
          ...(generate ? { app_token: app.appToken } : {}),
        };
      }
    }
    if (!auth) return { ok: false, error: "not_authed" };
    if (!found || found.app.revoked) return { ok: false, error: "invalid_auth" };
    const { app, kind } = found;
    const args = formBody(req.body);
    const host = req.headers.host ?? "127.0.0.1";

    if (method === "apps.connections.open") {
      if (kind !== "app") return { ok: false, error: "not_allowed_token_type" };
      return { ok: true, url: `ws://${host}/socket/${app.appId}?ticket=${randomBytes(6).toString("hex")}` };
    }
    if (kind !== "bot") return { ok: false, error: "not_allowed_token_type" };
    switch (method) {
      case "auth.test":
        reply.header("x-oauth-scopes", app.scopes.join(","));
        return {
          ok: true,
          url: "https://fejk.slack.invalid/",
          team: TEAM.name,
          team_id: TEAM.id,
          user: app.name,
          user_id: app.botUserId,
          bot_id: app.botId,
        };
      case "chat.postMessage": {
        let channel = args.channel ?? "";
        if (/^[UW]/.test(channel)) channel = state.dm(channel, app.botUserId).id;
        const ch = state.channels.get(channel);
        if (!ch) return { ok: false, error: "channel_not_found" };
        if (!ch.members.has(app.botUserId)) return { ok: false, error: "not_in_channel" };
        if (!args.text && !args.blocks) return { ok: false, error: "no_text" };
        const msg = state.post({
          channel,
          user: app.botUserId,
          text: args.text ?? "",
          threadTs: args.thread_ts || null,
          blocks: parseBlocks(args.blocks),
        });
        return { ok: true, channel, ts: msg.ts, message: view(msg) };
      }
      case "chat.update": {
        const msg = state.messages.find((m) => m.channel === args.channel && m.ts === args.ts);
        if (!msg) return { ok: false, error: "message_not_found" };
        if (msg.user !== app.botUserId) return { ok: false, error: "cant_update_message" };
        msg.text = args.text ?? msg.text;
        msg.blocks = parseBlocks(args.blocks) ?? msg.blocks;
        msg.edited = true;
        return { ok: true, channel: msg.channel, ts: msg.ts, text: msg.text };
      }
      case "chat.postEphemeral": {
        const ch = state.channels.get(args.channel ?? "");
        if (!ch) return { ok: false, error: "channel_not_found" };
        if (!ch.members.has(app.botUserId)) return { ok: false, error: "not_in_channel" };
        state.ephemerals.push({
          channel: ch.id,
          user: args.user ?? "",
          text: args.text ?? "",
          threadTs: args.thread_ts || null,
          fromUser: app.botUserId,
        });
        return { ok: true, message_ts: state.nextTs() };
      }
      case "conversations.replies": {
        const ch = state.channels.get(args.channel ?? "");
        if (!ch) return { ok: false, error: "channel_not_found" };
        if (!ch.members.has(app.botUserId)) return { ok: false, error: "not_in_channel" };
        const ts = args.ts ?? "";
        const list = state.messages.filter((m) => m.channel === ch.id && (m.ts === ts || m.threadTs === ts));
        const limit = Number(args.limit ?? 100);
        return { ok: true, messages: list.slice(0, limit).map(view), has_more: list.length > limit };
      }
      case "conversations.history": {
        const ch = state.channels.get(args.channel ?? "");
        if (!ch) return { ok: false, error: "channel_not_found" };
        const scope = ch.isIm ? "im:history" : ch.id.startsWith("G") ? "groups:history" : "channels:history";
        if (!app.scopes.includes(scope)) return { ok: false, error: "missing_scope", needed: scope, provided: app.scopes.join(",") };
        // Slack: a private channel the bot is not in does not exist for it.
        if (!ch.members.has(app.botUserId)) return { ok: false, error: ch.id.startsWith("C") ? "not_in_channel" : "channel_not_found" };
        const replies = (ts: string) => state.messages.filter((m) => m.channel === ch.id && m.threadTs === ts && m.ts !== ts).length;
        const top = state.messages.filter((m) => m.channel === ch.id && (!m.threadTs || m.threadTs === m.ts)).reverse();
        const limit = Number(args.limit ?? 100);
        return {
          ok: true,
          messages: top.slice(0, limit).map((m) => ({ ...view(m), ...(replies(m.ts) ? { reply_count: replies(m.ts) } : {}) })),
          has_more: top.length > limit,
        };
      }
      case "conversations.list": {
        const types = (args.types ?? "public_channel").split(",");
        for (const [type, scope] of [
          ["public_channel", "channels:read"],
          ["private_channel", "groups:read"],
        ] as const) {
          if (types.includes(type) && !app.scopes.includes(scope)) return { ok: false, error: "missing_scope", needed: scope, provided: app.scopes.join(",") };
        }
        // Public channels are listed for everyone, private ones only for their members (as in Slack).
        const list = [...state.channels.values()].filter((c) =>
          c.isIm ? false : c.id.startsWith("G") ? types.includes("private_channel") && c.members.has(app.botUserId) : types.includes("public_channel"),
        );
        return {
          ok: true,
          channels: list.map((c) => ({
            id: c.id,
            name: c.name,
            is_private: c.id.startsWith("G"),
            is_member: c.members.has(app.botUserId),
            num_members: c.members.size,
            topic: { value: c.topic ?? "" },
          })),
          response_metadata: { next_cursor: "" },
        };
      }
      case "conversations.open": {
        const user = (args.users ?? "").split(",")[0] ?? "";
        if (!state.users.has(user)) return { ok: false, error: "user_not_found" };
        return { ok: true, channel: { id: state.dm(user, app.botUserId).id } };
      }
      case "conversations.info": {
        const ch = state.channels.get(args.channel ?? "");
        if (!ch) return { ok: false, error: "channel_not_found" };
        return {
          ok: true,
          channel: {
            id: ch.id,
            name: ch.name ?? undefined,
            is_im: ch.isIm,
            is_member: ch.members.has(app.botUserId),
            is_private: ch.id.startsWith("G"),
            num_members: ch.members.size,
            topic: { value: ch.topic ?? "" },
          },
        };
      }
      case "users.info": {
        const u = state.users.get(args.user ?? "");
        if (!u) return { ok: false, error: "user_not_found" };
        const email = app.scopes.includes("users:read.email") ? u.email : null;
        return { ok: true, user: { ...userJson(u), profile: { display_name: u.name, email: email ?? undefined, bot_id: u.botId ?? undefined } } };
      }
      case "users.list": {
        if (!app.scopes.includes("users:read")) return { ok: false, error: "missing_scope", needed: "users:read", provided: app.scopes.join(",") };
        const email = app.scopes.includes("users:read.email");
        const members = [
          // Slack lists Slackbot as a bot too.
          { id: "USLACKBOT", team_id: TEAM.id, name: "slackbot", real_name: "Slackbot", is_bot: false, deleted: false, profile: { display_name: "Slackbot" } },
          ...[...state.users.values()].map((u) => ({
            ...userJson(u),
            profile: { display_name: u.name, email: email ? (u.email ?? undefined) : undefined, bot_id: u.botId ?? undefined },
          })),
        ];
        return { ok: true, members, response_metadata: { next_cursor: "" } };
      }
      case "users.lookupByEmail": {
        if (!app.scopes.includes("users:read.email")) return { ok: false, error: "missing_scope" };
        const want = (args.email ?? "").toLowerCase();
        const u = [...state.users.values()].find((x) => x.email && x.email.toLowerCase() === want);
        if (!u) return { ok: false, error: "users_not_found" };
        return { ok: true, user: { ...userJson(u), profile: { display_name: u.name, email: u.email } } };
      }
      default:
        return { ok: false, error: "unknown_method" };
    }
  });

  // ------------------------------------------------------------------ control (tests, e2e, development)
  const bad = (reply: { code(n: number): { send(b: unknown): unknown } }, error: string) => reply.code(400).send({ ok: false, error });

  server.post("/_fake/reset", async () => {
    state.reset();
    return { ok: true };
  });
  server.post<{ Body: { name: string; scopes?: string[] } }>("/_fake/apps", async (req) => ({ ok: true, ...state.createApp(req.body) }));
  /** A configuration token pair, as an admin generates it at api.slack.com/apps. */
  server.post<{ Body: { ttlSeconds?: number } }>("/_fake/config-tokens", async (req) => {
    const e = state.createConfigToken(req.body ?? {});
    return { ok: true, token: e.token, refreshToken: e.refreshToken, expiresAt: e.expiresAt };
  });
  server.post("/_fake/oauth/deny-next", async () => {
    state.denyNextAuthorize = true;
    return { ok: true };
  });
  server.post<{ Body: { appId: string } }>("/_fake/apps/revoke", async (req, reply) => {
    const app = state.apps.get(req.body.appId);
    if (!app) return bad(reply, "app_not_found");
    app.revoked = true;
    state.disconnect(app.appId);
    return { ok: true };
  });
  server.post<{ Body: FakeUserInput }>("/_fake/users", async (req) => ({ ok: true, ...state.createUser(req.body) }));
  server.post<{ Body: { name: string; members?: string[]; private?: boolean; topic?: string } }>("/_fake/channels", async (req) => {
    const ch = state.createChannel(req.body);
    return { ok: true, id: ch.id, name: ch.name };
  });
  server.post<{ Params: { id: string }; Body: { userId: string } }>("/_fake/channels/:id/members", async (req, reply) => {
    const ch = state.channels.get(req.params.id);
    if (!ch) return bad(reply, "channel_not_found");
    ch.members.add(req.body.userId);
    return { ok: true };
  });
  server.delete<{ Params: { id: string; userId: string } }>("/_fake/channels/:id/members/:userId", async (req, reply) => {
    const ch = state.channels.get(req.params.id);
    if (!ch) return bad(reply, "channel_not_found");
    ch.members.delete(req.params.userId);
    return { ok: true };
  });
  server.post<{ Body: { userId: string; appId: string } }>("/_fake/dm", async (req, reply) => {
    const app = state.apps.get(req.body.appId);
    if (!app || !state.users.has(req.body.userId)) return bad(reply, "not_found");
    return { ok: true, channel: state.dm(req.body.userId, app.botUserId).id };
  });
  server.post<{ Body: { user: string; channel: string; text: string; threadTs?: string | null; deliverTwice?: boolean } }>(
    "/_fake/messages",
    async (req, reply) => {
      const ch = state.channels.get(req.body.channel);
      if (!ch) return bad(reply, "channel_not_found");
      if (!state.users.has(req.body.user)) return bad(reply, "user_not_found");
      const msg = state.post(req.body);
      return { ok: true, ts: msg.ts, channel: msg.channel };
    },
  );
  server.get<{ Querystring: { channel?: string; threadTs?: string; user?: string } }>("/_fake/messages", async (req) => {
    const q = req.query;
    const list = state.messages.filter(
      (m) =>
        (!q.channel || m.channel === q.channel) &&
        (!q.threadTs || m.ts === q.threadTs || m.threadTs === q.threadTs) &&
        (!q.user || m.user === q.user),
    );
    return { ok: true, messages: list.map(view) };
  });
  server.get<{ Querystring: { user?: string; channel?: string } }>("/_fake/ephemerals", async (req) => ({
    ok: true,
    ephemerals: state.ephemerals.filter(
      (e) => (!req.query.user || e.user === req.query.user) && (!req.query.channel || e.channel === req.query.channel),
    ),
  }));
  server.post<{ Body: { user: string; channel: string; ts: string; actionId: string; value: string; twice?: boolean } }>(
    "/_fake/press",
    async (req, reply) => {
      try {
        state.press(req.body);
      } catch (err) {
        return bad(reply, (err as Error).message);
      }
      return { ok: true };
    },
  );
  server.post<{ Body: { method: string; count?: number; retryAfter?: number } }>("/_fake/rate-limit", async (req) => {
    state.rateLimits.set(req.body.method, { count: req.body.count ?? 1, retryAfter: req.body.retryAfter ?? 1 });
    return { ok: true };
  });
  server.post<{ Body: { appId: string; refresh?: boolean } }>("/_fake/disconnect", async (req) => {
    state.disconnect(req.body.appId, req.body.refresh === true);
    return { ok: true };
  });
  server.post<{ Body: { appId: string } }>("/_fake/mute", async (req) => {
    state.mute(req.body.appId);
    return { ok: true };
  });
  server.get("/_fake/state", async () => ({
    ok: true,
    apps: [...state.apps.values()].map((a) => ({
      appId: a.appId,
      name: a.name,
      botUserId: a.botUserId,
      connections: state.connectedCount(a.appId),
      installed: a.installed,
      manifest: a.manifest,
    })),
    users: [...state.users.values()],
    channels: [...state.channels.values()].map((c) => ({ id: c.id, name: c.name, isIm: c.isIm, members: [...c.members] })),
    calls: state.calls,
  }));

  const host = opts.host ?? "127.0.0.1";
  await server.listen({ port: opts.port ?? 0, host });
  const addr = server.server.address();
  const port = typeof addr === "object" && addr ? addr.port : (opts.port ?? 0);
  const url = `http://${host}:${port}`;
  return {
    state,
    url,
    apiBase: `${url}/api`,
    server,
    async close() {
      for (const set of state.sockets.values()) for (const s of set) s.close();
      await server.close();
    },
  };
}
