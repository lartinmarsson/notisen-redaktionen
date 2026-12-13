import type { SlackConfig } from "../config.js";
import { sleep } from "../lib/time.js";

/**
 * M6 step B: a small client for the Slack Web API methods the bridge uses. Every call goes to
 * `config.apiBase` (default https://slack.com/api; the fake Slack in development and tests).
 * Rate limits (X-02): a 429 answer is retried after Slack's Retry-After, at most `maxRetries` times.
 */

export class SlackApiError extends Error {
  constructor(
    /** Slack's error code ("invalid_auth", "channel_not_found", "not_in_channel", "ratelimited", …) or "network". */
    readonly code: string,
    message?: string,
    /** missing_scope: the scope(s) Slack says the call needs ("channels:history"). */
    readonly needed?: string,
  ) {
    super(message ?? code);
  }
}

/** Errors that mean the token itself is wrong: no point retrying until the owner enters new tokens. */
export const AUTH_ERRORS = new Set(["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "not_allowed_token_type"]);

export interface SlackResponse {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}

export interface AuthTestResult {
  teamId: string | null;
  teamName: string | null;
  userId: string;
  userName: string | null;
  botId: string | null;
  scopes: string[];
}

export interface SlackUserInfo {
  id: string;
  name: string;
  realName: string | null;
  email: string | null;
  isBot: boolean;
  botId: string | null;
  /** Step D: the user's workspace and Slack's flags, so e-mail matching can be limited to full members. */
  teamId: string | null;
  deleted: boolean;
  /** A guest: is_restricted (multi-channel) or is_ultra_restricted (single-channel). */
  restricted: boolean;
  /** is_stranger: someone from another organisation seen through a shared channel. */
  stranger: boolean;
}

export interface SlackReply {
  ts: string;
  threadTs: string | null;
  user: string | null;
  botId: string | null;
  text: string;
  subtype: string | null;
  files: boolean;
  /** Replies in the thread this message starts (0 if none). */
  replyCount: number;
  /** A bot's post without a user: the name it posted as. */
  username: string | null;
}

/** A channel as conversations.list / conversations.info give it (slack_read). */
export interface SlackChannel {
  id: string;
  name: string | null;
  isPrivate: boolean;
  isMember: boolean;
  topic: string | null;
  members: number | null;
}

export class SlackApi {
  constructor(
    private readonly config: SlackConfig,
    private readonly token: string,
  ) {}

  /** POST {base}/{method}, form-encoded (works for every method; objects are sent as JSON strings). */
  async call(method: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<SlackResponse> {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(args)) {
      if (v === undefined || v === null) continue;
      body.set(k, typeof v === "string" ? v : JSON.stringify(v));
    }
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(`${this.config.apiBase}/${method}`, {
          method: "POST",
          // No token: methods that take their credentials as arguments (oauth.v2.access, tooling.tokens.rotate).
          headers: {
            ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
            "content-type": "application/x-www-form-urlencoded; charset=utf-8",
          },
          body,
          signal: signal ?? AbortSignal.timeout(15_000),
        });
      } catch (err) {
        throw new SlackApiError("network", `Slack gick inte att nå: ${(err as Error).message}`);
      }
      if (res.status === 429) {
        const after = Number(res.headers.get("retry-after") ?? "1");
        const wait = Math.min(Number.isFinite(after) && after >= 0 ? after * 1000 : 1000, this.config.maxRetryAfterMs);
        await res.body?.cancel().catch(() => undefined);
        if (attempt >= this.config.maxRetries) throw new SlackApiError("ratelimited", "Slack begränsar anropen just nu (rate limit).");
        await sleep(wait, signal);
        continue;
      }
      let json: SlackResponse;
      try {
        json = (await res.json()) as SlackResponse;
      } catch {
        throw new SlackApiError("bad_response", `Slack svarade med status ${res.status}.`);
      }
      if (!json.ok) {
        // invalid_manifest: Slack lists what is wrong ({message, pointer}).
        const detail = Array.isArray(json.errors)
          ? (json.errors as { message?: unknown; pointer?: unknown }[]).map((e) => `${String(e.pointer ?? "")} ${String(e.message ?? "")}`.trim()).join("; ")
          : undefined;
        throw new SlackApiError(json.error ?? "unknown_error", detail || undefined, typeof json.needed === "string" ? json.needed : undefined);
      }
      // auth.test: the token's scopes come in a header.
      if (method === "auth.test") json["__scopes"] = res.headers.get("x-oauth-scopes") ?? "";
      return json;
    }
  }

  async authTest(): Promise<AuthTestResult> {
    const r = await this.call("auth.test");
    return {
      teamId: str(r.team_id),
      teamName: str(r.team),
      userId: String(r.user_id ?? ""),
      userName: str(r.user),
      botId: str(r.bot_id),
      scopes: String(r["__scopes"] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    };
  }

  /** Socket Mode: a one-time WebSocket address (needs the app-level token). */
  async openConnection(): Promise<string> {
    const r = await this.call("apps.connections.open");
    const url = str(r.url);
    if (!url) throw new SlackApiError("bad_response", "Slack gav ingen adress för Socket Mode.");
    return url;
  }

  async postMessage(args: { channel: string; text: string; threadTs?: string | null; blocks?: unknown[] }): Promise<{ ts: string; channel: string }> {
    const r = await this.call("chat.postMessage", {
      channel: args.channel,
      text: args.text,
      thread_ts: args.threadTs || undefined,
      blocks: args.blocks,
      unfurl_links: false,
      unfurl_media: false,
    });
    return { ts: String(r.ts ?? ""), channel: String(r.channel ?? args.channel) };
  }

  async update(args: { channel: string; ts: string; text: string; blocks?: unknown[] }): Promise<void> {
    await this.call("chat.update", { channel: args.channel, ts: args.ts, text: args.text, blocks: args.blocks ?? [] });
  }

  async postEphemeral(args: { channel: string; user: string; text: string; threadTs?: string | null }): Promise<void> {
    await this.call("chat.postEphemeral", { channel: args.channel, user: args.user, text: args.text, thread_ts: args.threadTs || undefined });
  }

  /** A thread's messages, oldest first (at most `limit`). */
  async replies(channel: string, ts: string, limit = 100): Promise<SlackReply[]> {
    const r = await this.call("conversations.replies", { channel, ts, limit });
    return messagesOf(r);
  }

  /** slack_read: a channel's latest top-level messages, newest first (needs channels:history / groups:history). */
  async history(channel: string, limit: number): Promise<SlackReply[]> {
    return messagesOf(await this.call("conversations.history", { channel, limit }));
  }

  /** slack_read: the workspace's channels the bot can see, not archived (needs channels:read and groups:read). */
  async listChannels(maxPages = 10): Promise<SlackChannel[]> {
    const out: SlackChannel[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const r = await this.call("conversations.list", { types: "public_channel,private_channel", exclude_archived: true, limit: 200, cursor });
      for (const ch of Array.isArray(r.channels) ? (r.channels as Record<string, unknown>[]) : []) out.push(channelOf(ch));
      cursor = str(((r.response_metadata ?? {}) as Record<string, unknown>).next_cursor) ?? undefined;
      if (!cursor) break;
    }
    return out;
  }

  /** slack_read: one channel by id (needs channels:read / groups:read). */
  async channel(id: string): Promise<SlackChannel> {
    const r = await this.call("conversations.info", { channel: id });
    return channelOf((r.channel ?? { id }) as Record<string, unknown>);
  }

  /** The DM channel between the bot and a user. */
  async openDm(user: string): Promise<string> {
    const r = await this.call("conversations.open", { users: user });
    const ch = (r.channel ?? {}) as Record<string, unknown>;
    const id = str(ch.id);
    if (!id) throw new SlackApiError("bad_response");
    return id;
  }

  async channelInfo(channel: string): Promise<{ id: string; name: string | null; isIm: boolean; isMember: boolean }> {
    const r = await this.call("conversations.info", { channel });
    const ch = (r.channel ?? {}) as Record<string, unknown>;
    return { id: String(ch.id ?? channel), name: str(ch.name), isIm: ch.is_im === true, isMember: ch.is_member === true || ch.is_im === true };
  }

  /** The Slack user with this e-mail address (needs users:read.email); null if none. */
  async lookupByEmail(email: string): Promise<SlackUserInfo | null> {
    try {
      const r = await this.call("users.lookupByEmail", { email });
      const u = (r.user ?? {}) as Record<string, unknown>;
      return str(u.id) ? userFrom(u, String(u.id)) : null;
    } catch (err) {
      if (err instanceof SlackApiError && err.code === "users_not_found") return null;
      throw err;
    }
  }

  /** The workspace's members, bots included (users.list; needs users:read). */
  async listUsers(maxPages = 10): Promise<SlackUserInfo[]> {
    const out: SlackUserInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const r = await this.call("users.list", { limit: 200, cursor });
      for (const u of Array.isArray(r.members) ? (r.members as Record<string, unknown>[]) : []) if (str(u.id)) out.push(userFrom(u, String(u.id)));
      cursor = str(((r.response_metadata ?? {}) as Record<string, unknown>).next_cursor) ?? undefined;
      if (!cursor) break;
    }
    return out;
  }

  async userInfo(user: string): Promise<SlackUserInfo> {
    const r = await this.call("users.info", { user });
    return userFrom((r.user ?? {}) as Record<string, unknown>, user);
  }
}

function userFrom(u: Record<string, unknown>, fallbackId: string): SlackUserInfo {
  const profile = (u.profile ?? {}) as Record<string, unknown>;
  return {
    id: String(u.id ?? fallbackId),
    name: str(profile.display_name) || str(u.real_name) || str(u.name) || fallbackId,
    realName: str(u.real_name),
    email: str(profile.email),
    isBot: u.is_bot === true,
    botId: str(profile.bot_id),
    teamId: str(u.team_id),
    deleted: u.deleted === true,
    restricted: u.is_restricted === true || u.is_ultra_restricted === true,
    stranger: u.is_stranger === true,
  };
}

/**
 * Step D: whether a Slack user may be matched to a person by e-mail – only a full member of the
 * connection's own workspace (same team id, not deleted, not a bot, not a guest, not a stranger).
 */
export function fullMemberOf(info: SlackUserInfo, teamId: string): boolean {
  return info.teamId === teamId && !info.deleted && !info.isBot && !info.restricted && !info.stranger;
}

function messagesOf(r: SlackResponse): SlackReply[] {
  const list = Array.isArray(r.messages) ? (r.messages as Record<string, unknown>[]) : [];
  return list.map((m) => ({
    ts: String(m.ts ?? ""),
    threadTs: str(m.thread_ts),
    user: str(m.user),
    botId: str(m.bot_id),
    text: String(m.text ?? ""),
    subtype: str(m.subtype),
    files: Array.isArray(m.files) && m.files.length > 0,
    replyCount: typeof m.reply_count === "number" ? m.reply_count : 0,
    username: str(m.username) ?? str(((m.bot_profile ?? {}) as Record<string, unknown>).name),
  }));
}

function channelOf(ch: Record<string, unknown>): SlackChannel {
  const topic = str(((ch.topic ?? {}) as Record<string, unknown>).value);
  return {
    id: String(ch.id ?? ""),
    name: str(ch.name),
    isPrivate: ch.is_private === true,
    isMember: ch.is_member === true,
    topic,
    members: typeof ch.num_members === "number" ? ch.num_members : null,
  };
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}
