import { z } from "zod";
import { AUTH_ERRORS, type SlackChannel, SlackApiError, type SlackReply } from "../../slack/api.js";
import type { SlackToolClient } from "../../slack/service.js";
import { defineTool, type ToolContext, ToolError } from "../types.js";

/**
 * slack_read / slack_post: the bot reads and posts in Slack with its own Slack app (the bridge's bot token).
 * Offered only while the bot's connection is on (needsSlack) and only in its owner's own runs
 * (notForOtherOwners). What it reads is outside content: the run is tainted (G-07).
 */

/** The scopes reading needs (all part of the bridge's setup). */
const READ_SCOPES = "channels:read, channels:history, groups:read, groups:history och users:read";
const MAX_TEXT = 1000;

const when = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Stockholm",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

const kanal = z.string().trim().min(1).max(100).describe("#namn eller kanal-id");
const trad = z
  .string()
  .trim()
  .regex(/^\d{6,}\.\d+$/, { error: "Ange trådens id (trad), t.ex. 1700000001.000200" })
  .describe("trådens id (trad) från slack_read");

async function client(ctx: ToolContext): Promise<SlackToolClient> {
  const c = await ctx.app.slack.toolClient(ctx.botId);
  if (!c) throw new ToolError("Boten har ingen Slack-koppling som är på. Ägaren kopplar en Slack-app under botens inställningar → Slack.");
  return c;
}

/** Slack's error as a plain Swedish message (missing scope: which one to add, and to reinstall). */
function failure(err: unknown, name?: string, bot?: string | null): never {
  if (!(err instanceof SlackApiError)) throw err;
  const code = err.code;
  if (code === "missing_scope") {
    throw new ToolError(
      `Slack-appen saknar behörigheten ${err.needed ?? READ_SCOPES}. Lägg till den i Slack-appen under OAuth & Permissions → ` +
        "Bot Token Scopes och installera om appen (Reinstall to Workspace).",
    );
  }
  if (code === "not_in_channel" || (code === "channel_not_found" && name)) throw notMember(name ?? "kanalen", bot);
  if (code === "ratelimited") throw new ToolError("Slack begränsar anropen just nu (rate limit). Försök igen om en stund.");
  if (code === "network") throw new ToolError("Slack gick inte att nå just nu.");
  if (AUTH_ERRORS.has(code)) throw new ToolError(`Slack godkände inte botens token (${code}). Ägaren anger nya tokens under botens inställningar → Slack.`);
  throw new ToolError(`Slack svarade med ett fel (${code}).`);
}

function notMember(name: string, bot: string | null | undefined): ToolError {
  return new ToolError(`Boten är inte med i ${name} – bjud in den med /invite @${bot ?? "boten"} i kanalen.`);
}

function label(ch: SlackChannel): string {
  return ch.name ? `#${ch.name}` : ch.id;
}

/** "#redaktion", "redaktion", "<#C0123|redaktion>" or an id → the channel. Throws a plain message if not found. */
async function findChannel(c: SlackToolClient, raw: string): Promise<SlackChannel> {
  const pasted = /^<#([CG][A-Z0-9]+)(?:\|[^>]*)?>$/.exec(raw)?.[1];
  const id = pasted ?? (/^[CG][A-Z0-9]{6,}$/.test(raw) ? raw : null);
  try {
    if (id) return await c.api.channel(id);
    const name = raw.replace(/^#/, "").toLowerCase();
    const hit = (await c.api.listChannels()).find((ch) => ch.name?.toLowerCase() === name);
    if (hit) return hit;
  } catch (err) {
    if (!(err instanceof SlackApiError && err.code === "channel_not_found")) failure(err, id ?? raw, c.botName);
  }
  throw new ToolError(
    `Hittar ingen kanal ${raw.startsWith("#") ? raw : `#${raw}`} som boten kan se. En privat kanal syns först när boten är inbjuden (/invite @${c.botName ?? "boten"}).`,
  );
}

async function memberChannel(c: SlackToolClient, raw: string): Promise<SlackChannel> {
  const ch = await findChannel(c, raw);
  if (!ch.isMember) throw notMember(label(ch), c.botName);
  return ch;
}

async function channelList(c: SlackToolClient): Promise<string> {
  let all: SlackChannel[];
  try {
    all = await c.api.listChannels();
  } catch (err) {
    failure(err);
  }
  const mine = all.filter((ch) => ch.isMember);
  if (!mine.length) return `Boten är inte med i någon kanal än. Bjud in den med /invite @${c.botName ?? "boten"} i en kanal.`;
  const lines = mine.map((ch) => {
    const parts = [`${label(ch)} (${ch.id}${ch.isPrivate ? ", privat" : ""})`];
    if (ch.topic) parts.push(`ämne: ${ch.topic.replace(/\s+/g, " ").slice(0, 150)}`);
    if (ch.members !== null) parts.push(`${ch.members} medlemmar`);
    return `- ${parts.join(" – ")}`;
  });
  return `Kanaler som boten är med i (${mine.length}):\n${lines.join("\n")}${await externalLine(c)}`;
}

/** The external bots the owner allowed (another system's Slack apps), so the bot knows whom it may @mention. */
async function externalLine(c: SlackToolClient): Promise<string> {
  const names = await c.externalBots();
  return names.length ? `\n\nExterna botar (utanför Redaktionen) som du får tilltala med @Namn i slack_post: ${names.join(", ")}.` : "";
}

async function line(c: SlackToolClient, m: SlackReply, thread: boolean): Promise<string> {
  const who = m.user ? (m.user === c.botUserId ? "Du (boten)" : await c.nameOf(m.user)) : (m.username ?? "en app");
  const at = when.format(new Date(Number(m.ts.split(".")[0]) * 1000));
  let text = (await c.plain(m.text)).replace(/\s*\n\s*/g, " / ").trim();
  if (m.files) text = `${text}${text ? " " : ""}(fil bifogad, läses inte)`;
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)} …`;
  const replies = !thread && m.replyCount > 0 ? ` [${m.replyCount} svar, trad ${m.ts}]` : "";
  return `- ${at} ${who}: ${text || "(tomt)"}${replies}`;
}

export const slackReadTool = defineTool({
  name: "slack_read",
  description:
    "Läs Slack med botens egen Slack-app. Utan argument: kanalerna boten är med i. kanal: senaste inläggen. kanal + trad: en tråd.",
  schema: z.object({
    kanal: kanal.optional(),
    trad: trad.optional(),
    sok: z.string().trim().min(1).max(200).optional(),
    antal: z.number().int().min(1).max(100).default(20),
  }),
  toolClass: "read",
  categories: [],
  returnsExternalContent: true,
  needsSlack: true,
  notForOtherOwners: true,
  statusLine: (a) => (a.kanal ? `Läser ${a.kanal} i Slack …` : "Läser Slack …"),
  summarize: (a) => (a.kanal ? `Läs ${a.kanal}${a.trad ? ` (tråd ${a.trad})` : ""} i Slack` : "Lista Slack-kanalerna boten är med i"),
  async execute(args, ctx) {
    const c = await client(ctx);
    if (args.sok) {
      return (
        "Sökning i Slack går inte med botens egen Slack-app: Slack låter bara en persons konto söka. " +
        "Ägaren kan koppla sitt eget Slack-konto under Appar (Slacks MCP) för att söka.\n\n" +
        (await channelList(c))
      );
    }
    if (args.trad && !args.kanal) throw new ToolError("Ange kanalen också: en tråd (trad) hör till en kanal.");
    if (!args.kanal) return channelList(c);
    const ch = await memberChannel(c, args.kanal);
    let msgs: SlackReply[];
    try {
      msgs = args.trad ? await c.api.replies(ch.id, args.trad, args.antal) : (await c.api.history(ch.id, args.antal)).reverse();
    } catch (err) {
      if (err instanceof SlackApiError && err.code === "thread_not_found") throw new ToolError(`Hittar ingen tråd ${args.trad} i ${label(ch)}.`);
      failure(err, label(ch), c.botName);
    }
    const lines: string[] = [];
    for (const m of msgs) lines.push(await line(c, m, !!args.trad));
    if (args.trad) {
      const total = (msgs[0]?.replyCount ?? 0) + 1;
      const more = total > msgs.length ? ` (de första ${msgs.length} av ${total})` : "";
      return `Tråd ${args.trad} i ${label(ch)}${more}, äldst först:\n${lines.join("\n") || "(tom)"}`;
    }
    if (!lines.length) return `Inga inlägg i ${label(ch)}.`;
    return `${label(ch)}: de ${lines.length} senaste inläggen, äldst först (läs en tråd med kanal + trad):\n${lines.join("\n")}`;
  },
});

export const slackPostTool = defineTool({
  name: "slack_post",
  description:
    "Posta ett inlägg i Slack som boten, i en kanal den är med i (trad: svara i en tråd). @Namn blir ett omnämnande av en person, en bot i Redaktionen eller en tillåten extern bot.",
  schema: z.object({
    kanal,
    text: z.string().trim().min(1).max(4000),
    trad: trad.optional(),
  }),
  toolClass: "write",
  categories: ["send_external"],
  needsSlack: true,
  notForOtherOwners: true,
  statusLine: (a) => `Postar i ${a.kanal} i Slack …`,
  summarize: (a) => `Posta i Slack som boten\nKanal: ${a.kanal}${a.trad ? `\nTråd: ${a.trad}` : ""}\n\n${a.text}`,
  // Checked before a card: the owner is not asked about a post that cannot be made.
  async precheck(args, ctx) {
    try {
      await memberChannel(await client(ctx), args.kanal);
      return null;
    } catch (err) {
      if (err instanceof ToolError) return err.message;
      throw err;
    }
  },
  async describeForApproval(args, ctx) {
    let where = args.kanal;
    try {
      const c = await ctx.app.slack.toolClient(ctx.botId);
      if (c) where = label(await findChannel(c, args.kanal));
    } catch {
      // The card shows the channel as given.
    }
    return `Posta i Slack som boten\nKanal: ${where}${args.trad ? `\nTråd: ${args.trad}` : ""}\n\n${args.text}`;
  },
  async execute(args, ctx) {
    const c = await client(ctx);
    const ch = await memberChannel(c, args.kanal);
    let ts: string;
    try {
      ts = await c.post(ch.id, args.text, args.trad ?? null);
    } catch (err) {
      failure(err, label(ch), c.botName);
    }
    return `Postat i ${label(ch)}${args.trad ? ` (tråd ${args.trad})` : ""}. trad: ${args.trad ?? ts}`;
  },
});
