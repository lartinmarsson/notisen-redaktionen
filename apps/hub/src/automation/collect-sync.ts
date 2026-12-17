import { and, desc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { bots, events, toolCalls, users, webhookEvents, webhooks } from "../db/schema.js";
import { formatToolResult } from "../connectors/result.js";
import { collectReceipt, collectTask, parseCollect, type CollectGrant } from "../gateway/collect.js";
import { riksLinkHash } from "../gateway/editorial.js";
import { newsSourceHash } from "../gateway/tools/web-fetch.js";

type Card = NonNullable<ReturnType<typeof parseCollect>> & { title: string; originals?: unknown };
type Candidate = { article: string; args: Record<string, unknown> };
const urls = z.array(z.object({ url: z.string() }));
const sourceHashes = (sources: unknown) => (urls.safeParse(sources).data ?? []).flatMap(s => {
  const u = URL.parse(s.url);
  // A shared home page, feed or index is not an event identifier.
  if (!u || u.protocol !== "https:" || u.pathname.split("/").filter(Boolean).length < 2 ||
      !/\d{3}|[\p{L}]{3}-[\p{L}]{3}/u.test(u.pathname) || /(?:rss|feed|index)\b/i.test(u.pathname)) return [];
  return newsSourceHash(s.url) ?? [];
});

// The Commission republishes releases under different paths. Accept only the
// exact original title including numbers, on its own press sites, paired
// with a distinctive name in both Swedish headlines and the release URL.
const releases = z.array(z.object({ url: z.string(), title: z.string().nullish() }));
function mirrors(card: Card, sharedWords: string[], sources: unknown) {
  const normalize = (s?: string | null) => s?.normalize("NFC").toLowerCase()
    .replace(/^ip\/\d{2}\/\d+:\s*/, "").replace(/\s+\(svensk version:.*\)$/u, "").replace(/\s+/g," ").trim();
  return (releases.safeParse(card.originals).data ?? []).some(original => {
    const hash = newsSourceHash(original.url);
    if (!hash || !card.sources.includes(hash) ||
        !/^https:\/\/ec\.europa\.eu\/commission\/presscorner\/detail\/en\/ip_\d{2}_\d+\/?$/i.test(original.url)) return false;
    const title = normalize(original.title);
    if (!title || title.length < 50 || !/\d/.test(title) || title.split(" ").length < 7) return false;
    return (releases.safeParse(sources).data ?? []).some(source =>
      /^https:\/\/digital-strategy\.ec\.europa\.eu\/en\/news\/[a-z0-9-]+\/?$/i.test(source.url) &&
      normalize(source.title) === title && sharedWords.some(w => w.length >= 5 &&
        title.split(" ").includes(w) && new URL(source.url).pathname.split("-").includes(w)));
  });
}

export function matchesCard(card: Card, candidate: Candidate) {
  const { event_id, sources, title } = candidate.args;
  if (event_id === card.id) return true;
  if (event_id && event_id !== candidate.article) return false;
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? []);
  const headline = typeof title === "string" && words(title);
  if (!headline) return false;
  const shared = [...words(card.title)].filter(w => headline.has(w));
  return (shared.length >= 3 && sourceHashes(sources).some(s => card.sources.includes(s))) ||
    (shared.length > 0 && mirrors(card, shared, sources));
}

const verified = "collect.reconciled";
const attempted = "collect.confirmation_sent";
type Operation = "riks__get_article" | "leif__story" | "leif__set_status";

// A separate server task, never an action supplied by a model. Re-resolve the
// bot, grant, connector revision, credentials and effective rule on each call.
async function connector(app: AppContext, grant: CollectGrant, name: Operation, args: Record<string, string>, signal: AbortSignal) {
  const { botId, ownerId, hookId } = grant;
  const [active] = await app.db.select({ id: webhooks.id }).from(webhooks)
    .innerJoin(bots, eq(bots.id, webhooks.botId)).innerJoin(users, eq(users.id, bots.ownerId))
    .where(and(eq(webhooks.id, hookId), eq(webhooks.ownerId, ownerId), eq(bots.ownerId, ownerId), eq(bots.id, botId),
      eq(bots.autonomy, "free"), eq(bots.paused, false), eq(bots.archived, false), isNull(users.deactivatedAt),
      eq(webhooks.paused, false), eq(webhooks.task, collectTask), isNull(webhooks.skillId), isNull(webhooks.slackChannelId),
      sql`${webhooks.collectGrant} = ${JSON.stringify(grant)}::jsonb`,
      sql`floor(extract(epoch from ${webhooks.secretCreatedAt})*1000) = ${grant.keyDate}`));
  const pin = grant.pins[name];
  const t = active && pin && await app.connectors.resolveForBot(botId, ownerId, name);
  const url = name === "riks__get_article" ? "https://notisen.se/api/mcp" : "https://leif.srv1589190.hstgr.cloud/mcp";
  if (!t || !pin || t.refusal || t.needsAuth || !t.tool.reviewed || t.connector.id !== pin.connector ||
      t.connector.kind !== "remote" || t.connector.url !== url || t.tool.connector?.reviewedHash !== pin.hash ||
      t.tool.categories.some(c => c !== "send_external") || !t.tool.schema.safeParse(args).success) throw Error("Tool changed");
  const rule = await app.gateway.effectiveRule(botId, t.tool);
  if (!rule.enabled || rule.rule !== "allow") throw Error("Rule changed");
  signal.throwIfAborted();
  const raw = await app.connectors.pool.callTool(pin.connector, ownerId, name.split("__")[1]!, args, signal,
    undefined, t.connector.configVersion);
  const result = formatToolResult(raw, 500_000);
  if (result.isError || result.empty) throw Error("Missing receipt");
  return result.text;
}

const liveArticle = z.object({ article: z.object({ id: z.string(), url: z.string(), status: z.literal("published"),
  visible_to_readers: z.literal(true), image: z.object({ src: z.string().trim().min(1) }),
  event_id: z.string().nullish(), title: z.string(), sources: z.unknown() }) });

export async function syncCard(card: Card, article: string, owner: string,
  call: (name: Operation, args: Record<string, string>) => Promise<string>, claim: () => Promise<boolean>) {
  const read = async () => collectReceipt("leif__story", { id: card.id }, await call("leif__story", { id: card.id }), owner);
  const confirmed = (r: Awaited<ReturnType<typeof read>>) => r?.collect?.phase === "confirmed" && r.article === article;
  const current = await read();
  if (confirmed(current)) return true;
  if (current?.collect?.phase !== "card") return false;
  const parsed = liveArticle.safeParse(JSON.parse(await call("riks__get_article", { id: article })));
  if (!parsed.success) return false;
  const a = parsed.data.article;
  const shared = card.sources.filter(s => !!s && current.collect?.hashes?.includes(s));
  if (a.id !== article || !riksLinkHash(a.url) || !matchesCard({ ...card, sources: shared }, { article, args: a })) return false;
  if (!(await claim())) return false;
  // Even a timeout may have committed. Next ticks only read the acknowledgement.
  await call("leif__set_status", { story_id: card.id, nextgen_id: article, status: "published" });
  return confirmed(await read());
}

export async function reconcileCollect(app: AppContext) {
  const since = new Date(app.clock.now().valueOf() - 3 * 86400_000);
  const hooks = await app.db.select().from(webhooks).where(and(isNotNull(webhooks.collectGrant), eq(webhooks.paused, false)));
  for (const hook of hooks) {
    const g = hook.collectGrant;
    if (!g?.automatic || g.ownerId !== hook.ownerId || g.botId !== hook.botId || g.hookId !== hook.id ||
        hook.relayInbox || hook.secretCreatedAt.valueOf() !== g.keyDate || hook.task !== collectTask) continue;
    const queue = await app.db.select({ id: webhookEvents.id, body: webhookEvents.body, key: webhookEvents.eventId,
      at: webhookEvents.receivedAt }).from(webhookEvents)
      .where(and(eq(webhookEvents.webhookId, hook.id), eq(webhookEvents.botId, g.botId), eq(webhookEvents.test, false),
        gte(webhookEvents.receivedAt, since), isNotNull(webhookEvents.signatureHash), inArray(webhookEvents.status, ["completed", "failed"])));
    if (!queue.length) continue;
    const history = await app.db.select({ id: events.objectId, type: events.type }).from(events).where(and(
      eq(events.botId, g.botId), gte(events.createdAt, since), inArray(events.type, [verified, attempted])));
    const receipts = await app.db.select({ ref: toolCalls.editorial, connector: toolCalls.connectorId,
      at: toolCalls.createdAt, args: toolCalls.arguments, name: toolCalls.tool }).from(toolCalls).where(and(
      eq(toolCalls.botId, g.botId), gte(toolCalls.createdAt, since), eq(toolCalls.outcome, "ok"), isNotNull(toolCalls.editorial),
      inArray(toolCalls.tool, ["riks__create_article","riks__publish_article","leif__story"]))).orderBy(desc(toolCalls.createdAt));
    const good = receipts.filter(r => r.ref?.ownerId === g.ownerId && r.connector === g.pins[r.name]?.connector);
    const matches = queue.flatMap(event => {
      if (event.at.valueOf() < g.since) return [];
      const c = parseCollect(event.body);
      if (!c || event.key !== "leif:notisen.se:collect:" + c.id) return [];
      const { title, sources } = JSON.parse(event.body);
      const card = { ...c, title: typeof title === "string" ? title : "", originals: sources };
      const candidates = good.filter(r => r.name === "riks__create_article" && r.ref?.site === "riks" &&
        Math.abs(event.at.valueOf() - r.at.valueOf()) < 86400_000 &&
        (r.ref.action === "publish" || (r.ref.action === "draft" &&
          good.some(p => p.ref?.action === "publish" && p.ref.site === "riks" && p.ref.article === r.ref?.article && p.at >= r.at))) &&
        matchesCard(card, { article: r.ref.article, args: r.args }));
      return candidates.length === 1 ? [{ card, event, article: candidates[0]!.ref!.article }] : [];
    });
    for (const { card, event, article } of matches) {
      if (history.some(h => h.id === event.id && h.type === verified) ||
          good.some(r => r.ref?.collect?.phase === "confirmed" &&
            (r.ref.collect.story === card.id || r.ref.article === article))) continue;
      if (matches.some(m => m.article === article && m.card.id !== card.id)) continue;
      const record = (type: string) => ({ actorType: "system" as const, type, botId: g.botId, ownerId: g.ownerId,
        objectType: "webhook_event", objectId: event.id, payload: { article, story: card.id } });
      try {
        const signal = AbortSignal.timeout(25_000);
        const ok = await syncCard(card, article, g.ownerId, (name,args) => connector(app,g,name,args,signal),
          () => app.db.transaction(async tx => {
            await tx.select({ id: webhookEvents.id }).from(webhookEvents).where(eq(webhookEvents.id,event.id)).for("update");
            const [sent] = await tx.select({ id: events.id }).from(events).where(and(eq(events.objectId,event.id),
              inArray(events.type,[verified,attempted]))).limit(1);
            if (sent) return false;
            await tx.insert(events).values(record(attempted));
            return true;
          }));
        if (ok) await app.db.insert(events).values(record(verified));
      } catch { console.warn("Collect sync not confirmed", event.id); }
    }
  }
}
