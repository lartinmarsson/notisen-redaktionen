import { isDeepStrictEqual } from "node:util";
import type { ReportDecision } from "@redaktionen/shared";
import { and, eq, inArray, lt } from "drizzle-orm";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { botConnectors, bots, connectors, messages, reportCases, routineRuns, runs, users } from "../db/schema.js";
import { privateThreadId } from "../services/bots.js";
import { badRequest, notFound } from "../lib/errors.js";
import { sha256 } from "../lib/crypto.js";
import { insertMessageRow, publishMessageCompleted, publishMessageCreated } from "../services/messages.js";
import type { RunRow } from "../services/serialize.js";
import { applyPatch, assessReport, type Assessment } from "./report-assess.js";
import { followReport } from "./report-followup.js";
import { articleLink, sourceLink } from "./report-links.js";
import { reportContext, reportTakedown } from "./report-context.js";
import { checkSocialPost } from "./report-social.js";
import type { ReportInput } from "./report-input.js";
import { type ReportMandate, reportGrant, reportTools, reviewStart } from "./report-mandate.js";

type Read = (name: string, args: Record<string, unknown>) => Promise<unknown>;
type Review = (system: string, data: string) => Promise<string>;
type Case = typeof reportCases.$inferSelect;
const report = z.object({
  id: z.string().uuid(), status: z.string(), articleUrl: z.string(), createdAt: z.string(),
  site: z.object({ id: z.string().uuid(), name: z.string(), domain: z.string() }),
  description: z.string().min(1), adminNotes: z.string().nullish(),
});
const index = z.object({ reports: z.array(report), total: z.number().int().nonnegative() });
const identity = z.object({ id: z.string().uuid(), url: z.string(), isPublished: z.boolean(), updatedAt: z.string() });
const detail = z.object({ report, article: identity });
const sourceFields = z.object({
  sourceUrl: z.unknown().optional(), sourceUrls: z.unknown().optional(), sources: z.unknown().optional(),
}).transform(({ sourceUrl, sourceUrls, sources }) => {
  const entries = [sourceUrl, ...[sourceUrls, sources].flatMap(v => Array.isArray(v) ? v.slice(0, 10) : [])];
  return entries.map(x => typeof x === "object" && x && "url" in x ? x.url : x)
    .filter((u): u is string => typeof u === "string" && u.length <= 510 && sourceLink(u));
});
const full = z.object({ article: identity.extend({
  externalId: z.string().regex(/^\d+$/u), title: z.string(), excerpt: z.string().nullish().transform(s => s ?? ""),
  content: z.string(), siteId: z.string().uuid(), siteName: z.string(), imageUrl: z.string().nullish(),
}) });
type Article = z.infer<typeof full>["article"];
type Snapshot = { article: Article; reportHash: string };
export type ReportPayload = {
  photo?: import("./picture-decision.js").PhotoCase;
  social?: import("./social-decision.js").SocialPayload;
  pendingSocial?: import("./social-decision.js").PendingSocial;
  link: string; since: number; snapshot?: Snapshot; assessment?: Assessment; result?: string;
  choice?: string; postId?: string; concern?: string;
  reviewOnly?: boolean; instructionHash?: string; decisionRunId?: string;
};
// An issue heading is selected by the server, not quoted from an unverified complaint.
function subject(text: string) {
  if (/lagfart|utgångspris|slutpris|budgiv|bostad|mäklar|fastighet|såld/iu.test(text))
    return "om en överlåtelse är bekräftad, vilket datum den gäller och vad beloppet avser";
  if (/porträtt|foto|bild/iu.test(text)) return "vem eller vad bilden föreställer och hur det framgår av originalbildens bildtext";
  if (/namn|person|identitet/iu.test(text)) return "vilken person uppgiften avser och hur identiteten har kontrollerats";
  if (/plats|väg|kommun|ortnamn|adress/iu.test(text)) return "vilken plats och kommun originaluppgifterna gäller";
  if (/klockan|datum|öppettid/iu.test(text)) return "vilken dag och tid som gäller enligt originalkällan";
  return "vilken uppgift i artikeln som kan styrkas av originalunderlaget";
}
const simple = (s: string) => s.replace(/[\p{C}[\]()*_<>~§#]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 360);
const open = (s: string) => s === "pending";
const heading = (a: Article) => simple(a.siteName) + " " + a.externalId;
const match = (a: Article, r: z.infer<typeof report>) => a.siteId === r.site.id && a.siteName === r.site.name &&
  /^[a-z0-9.-]+\.se$/iu.test(r.site.domain) && sourceLink(a.url) && r.articleUrl.endsWith("-" + a.externalId) &&
  a.url === "https://" + r.site.domain + r.articleUrl && new URL(a.url).pathname === r.articleUrl;

export async function locateReport(input: ReportInput, since: number, read: Read) {
  // Ignore all reader-supplied links and assertions. Match the last two fields
  // of the event to one server record, then fetch its article by internal UUID.
  const lines = input.text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const path = lines.at(-2)?.trim();
  const [site, stamp] = lines.at(-1)?.split("|").map(s => s.trim()) ?? [];
  if (!site || !path || !/^\/[\p{L}\d%/_-]+-\d+$/u.test(path) || !stamp ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(stamp) || !Number.isFinite(Date.parse(stamp)) ||
      Date.parse(stamp) < since || Math.abs(Date.parse(stamp) - Number(input.ts) * 1000) > 300_000) return null;
  // HUB lists newest first. A tie may extend across pages. Stop only after
  // the timestamp group is complete, never on a truncated or shifting window.
  const ids = new Set<string>();
  let total: number | undefined, hit: z.infer<typeof report> | null = null;
  let last = Infinity;
  for (let i = 0; i < 6; i++) {
    const page = index.parse(await read("hub__error_reports", { status: "all", limit: 8, offset: ids.size }));
    total ??= page.total;
    if (total !== page.total || !page.reports.length || ids.size + page.reports.length > total) return null;
    for (const r of page.reports) {
      const time = Date.parse(r.createdAt);
      if (!Number.isFinite(time) || time > last || ids.has(r.id)) return null;
      last = time;
      ids.add(r.id);
      if (r.articleUrl === path && r.createdAt === stamp && r.site.name.normalize("NFC") === site.normalize("NFC")) {
        if (hit) return null;
        hit = r;
      }
    }
    if (ids.size === total || last < Date.parse(stamp)) return hit;
  }
  return null;
}

async function current(read: Read, id: string) {
  const d = detail.parse(await read("hub__error_report", { id }));
  if (d.report.id !== id || !open(d.report.status) || !d.article.isPublished) return null;
  const raw = await read("hub__article", { article: d.article.id });
  const { article } = full.parse(raw);
  const sourceUrls = z.object({ article: sourceFields }).parse(raw).article;
  if (d.article.id !== article.id || d.article.url !== article.url || !article.isPublished ||
      d.article.updatedAt !== article.updatedAt || !match(article, d.report)) throw Error("Artikelns identitet ändrades.");
  return { article, reportHash: sha256(JSON.stringify(d.report)), description: d.report.description, sourceUrls };
}

// Read through the original review's read-only connector. The write belongs
// to the separate owner run and uses the ordinary gateway and bot permissions.
export async function prepareReportTakedown(app: AppContext, runId: string, signal: AbortSignal) {
  const c = await reportContext(app.db, runId);
  if (!c?.order || !c.reviewRunId) return null;
  const [entry] = await app.db.select({ review: runs, row: reportCases }).from(reportCases)
    .innerJoin(runs, eq(runs.id, reportCases.runId))
    .where(and(eq(reportCases.reportId, c.reportId), eq(reportCases.ownerId, c.ownerId),
      eq(runs.id, c.reviewRunId), eq(runs.botId, c.botId)));
  if (!entry?.review.routineRunId) return null;
  const grant = await reportGrant(app.db, entry.review, c.ownerId);
  const snapshot = entry.row.payload.snapshot;
  const pin = grant?.tools.hub__article;
  if (!grant || grant.mode !== "review" || !pin || !snapshot || grant.since !== entry.row.payload.since)
    throw Error("Granskningen ändrades.");
  const read = reportTools(app, entry.review, grant, signal);
  const fresh = await current(read, c.reportId);
  if (!fresh || fresh.reportHash !== snapshot.reportHash || !isDeepStrictEqual(fresh.article, snapshot.article))
    throw Error("Artikeln eller anmälan ändrades.");
  const article = snapshot.article;
  return {
    article, both: c.order === "both", connectorId: pin.id,
    verify: async () => {
      const verified = full.parse(await read("hub__article", { article: article.id })).article;
      return isDeepStrictEqual({ ...verified, updatedAt: article.updatedAt }, { ...article, isPublished: false });
    },
  };
}

export async function reportRelayRecipient(app: AppContext, ownerId: string) {
  const peers = await app.db.select({ id: bots.id, name: bots.name }).from(bots)
    .innerJoin(botConnectors, eq(botConnectors.botId, bots.id))
    .innerJoin(connectors, eq(connectors.id, botConnectors.connectorId))
    .where(and(eq(bots.ownerId, ownerId), eq(bots.archived, false), eq(bots.paused, false),
      eq(botConnectors.access, "read_write"), eq(connectors.enabled, true), eq(connectors.kind, "remote"),
      eq(connectors.url, "https://relay.notisen.se/mcp")));
  const matches = peers.filter(peer => /^(?:rille\b.*\brelay\b|relay\b)/iu.test(peer.name));
  return matches.length === 1 ? matches[0]!.id : null;
}

function reviewCard(a: Article, assessment: Assessment, description: string) {
  const patch = assessment.patch && applyPatch(a, assessment.patch) ? assessment.patch : undefined;
  const links = assessment.sources.filter(sourceLink).map(u => "[" + new URL(u).hostname.replace(/^www\./u, "") + "](" + u + ")");
  const proposal = assessment.proposal && simple(assessment.proposal);
  const change = patch ? "Byt ”" + patch.before + "” mot ”" + patch.after + "”." : proposal;
  const recommended = !links.length ? "other" :
    assessment.verdict === "dismiss" || assessment.recommended === "leave" ? "leave" :
    change && (assessment.verdict === "correct" || assessment.recommended === "apply") ? "apply" : "other";
  const decision: ReportDecision = {
    question: "Hur gör vi med " + heading(a) + "?", recommended,
    options: [
      { id: "apply", label: "Ändra enligt felanmälan", detail: change
        ? "Rätta i HUB efter ny kontroll. Kontrollera även Facebook utan att ändra där."
        : "Rätta bara om uppgiften kan bekräftas. Annars återkom med förslag." },
      { id: "leave", label: "Låt det stå", detail: "Avsluta i Stringer utan att ändra i HUB." },
      { id: "other", label: "Övrigt", detail: "Skriv här vad vi ska göra." },
    ],
  };
  const recommendation = recommended === "apply" ? "att vi ändrar enligt felanmälan." :
    recommended === "leave" ? "att vi låter artikeln stå." :
      "att vi inväntar säkrare underlag innan vi ändrar.";
  const summary = simple(description.replace(/https?:\/\/\S+|\S+@\S+|(?:\d[ -]*){9,}/gu, " ")).slice(0, 165);
  const text = "**" + articleLink(a) + "**" + (summary ? "\n\n**Anmält** · " + summary : "") +
    "\n\n" + simple(assessment.basis) + "\n\n**Jag rekommenderar " + recommendation + "**" +
    (change ? " " + change : "") + "\n\n" + (links.length ? links.join(" · ") + " · " : "");
  return { decision, text };
}

function choices(a: Article, review: Assessment): ReportDecision {
  const options: ReportDecision["options"] = [];
  if (review.patch && applyPatch(a, review.patch)) options.push({ id: "apply", label: "Rätta enligt förslaget",
    detail: "Ändra enbart den markerade texten i HUB." });
  options.push({ id: "unpublish", label: "Avpublicera artikeln i HUB", detail: "Facebook kontrolleras separat." },
    { id: "draft", label: "Ta fram en fråga till källan", detail: "Utkast här i chatten. Inget skickas." },
    { id: "leave", label: "Låt artikeln stå kvar", detail: "Avfärda felanmälan i HUB utan ändring." });
  return { question: "Hur gör vi med " + heading(a) + "?", options };
}
function explanation(a: Article, review: Assessment, concern: string) {
  const p = review.patch;
  const diff = p ? "\n\n**Mitt förslag i " + ({ title: "rubriken", excerpt: "ingressen", content: "brödtexten" })[p.field] +
    "**\n\nFrån ”" + p.before + "” till ”" + p.after + "”." : "";
  const sources = review.sources.filter(sourceLink).map((u, i) => "[Källa " + (i + 1) + "](" + u + ")");
  return "**" + articleLink(a) + "** · artikel " + a.externalId + "\n\n" +
    "Frågan gäller " + concern + ". " + simple(review.basis) +
    diff + "\n\n" + (p ? "Jag rekommenderar att du kontrollerar förslaget mot källan innan vi ändrar." :
      "Jag rekommenderar att vi ber om originalunderlaget innan vi ändrar.") +
    "\n\n" + (sources.length ? sources.join(" · ") + " · " : "");
}
const updateCase = (app: AppContext, row: Case, phase: string, payload: ReportPayload) =>
  app.db.update(reportCases).set({ phase, payload, updatedAt: new Date() })
    .where(and(eq(reportCases.id, row.id), eq(reportCases.phase, row.phase))).returning();

async function notify(app: AppContext, run: RunRow, row: Case, text: string, decision?: ReportDecision) {
  const message = await app.db.transaction(async tx => {
    const [active] = await tx.select({ id: bots.id }).from(bots).where(and(eq(bots.id, row.botId),
      eq(bots.ownerId, row.ownerId), eq(bots.archived, false))).for("share");
    if (!active) return;
    const [claimed] = await tx.update(reportCases).set({ phase: decision ? "waiting" : "attention", updatedAt: new Date() })
      .where(and(eq(reportCases.id, row.id), eq(reportCases.phase, row.phase))).returning();
    if (!claimed) return;
    const m = await insertMessageRow(tx, { senderType: "bot", senderBotId: row.botId, threadId: run.threadId,
      text: text + "[Felanmälan i Slack](" + row.payload.link + ")", important: true,
      reportDecision: decision, runId: run.id, routineId: row.routineId });
    await tx.update(reportCases).set({ messageId: m.id }).where(eq(reportCases.id, row.id));
    if (run.routineRunId) await tx.update(routineRuns).set({ deliveredTo: "updates" }).where(eq(routineRuns.id, run.routineRunId));
    return m;
  });
  if (message) {
    publishMessageCreated(app, { id: row.botId, ownerId: row.ownerId }, message);
    await app.notifications.notify({ userId: row.ownerId, botId: row.botId, kind: "suggestion",
      title: "Felanmälan behöver din bedömning", body: decision?.question ?? "En kontroll återstår. Se ärendet i Stringer.",
      urgent: true, link: decision ? { type: "report_decision", id: message.id } : { type: "bot", id: row.botId },
    }).catch(() => console.warn("Felanmälan finns i chatten men aviseringen misslyckades."));
  }
}

type Outcome = { complete: boolean; text: string; postId?: string };
async function status(read: Read, id: string, state: "resolved" | "dismissed" | "reviewed", note: string) {
  // Never resend an ambiguous write. Its result is established by an independent read.
  const before = await read("hub__error_report", { id });
  const check = z.object({ report });
  const prior = check.parse(before).report;
  if (prior.id !== id || !open(prior.status)) return false;
  await read("hub__error_report_update", { id, status: state, note }).catch(() => undefined);
  const r = check.parse(await read("hub__error_report", { id })).report;
  return r.id === id && r.status === state;
}

async function execute(row: Case, choice: string, read: Read): Promise<Outcome> {
  const { snapshot, assessment } = row.payload;
  if (!snapshot || !row.reportId || !assessment || row.phase !== "applying") throw Error("Saknar underlag.");
  const a = snapshot.article;
  const fresh = await current(read, row.reportId);
  if (!fresh || fresh.reportHash !== snapshot.reportHash || !isDeepStrictEqual(fresh.article, a)) {
    return { complete: false, text: "Artikeln eller anmälan har ändrats. Jag har inte skrivit över den. Det behövs en ny bedömning." };
  }
  if (choice === "leave") {
    const ok = await status(read, row.reportId, "dismissed", "Artikeln lämnas oförändrad efter granskning i Stringer.");
    return { complete: ok, text: ok ? "Artikeln är oförändrad. Jag har kontrollerat att anmälan är avfärdad i HUB." :
      "Artikeln är oförändrad. Jag kunde inte bekräfta att anmälan avfärdades." };
  }
  const p = assessment.patch;
  const replacement = p && applyPatch(a, p);
  const down = choice === "unpublish";
  if (down && !row.messageId) throw Error("Ett personligt beslut krävs.");
  if (!down && (choice !== "apply" || !p || !replacement)) throw Error("Ingen entydig rättelse.");
  const change = down ? "Artikeln avpublicerades efter beslut i Stringer." :
    "Ändrade ”" + p!.before + "” till ”" + p!.after + "”.";
  const expected = down ? { ...a, isPublished: false } : { ...a, [p!.field]: replacement };
  if (down) await read("hub__article_publish", { article: a.id, published: false }).catch(() => undefined);
  else await read("hub__article_update", { article: a.id, [p!.field]: replacement }).catch(() => undefined);
  const verified = full.parse(await read("hub__article", { article: a.id })).article;
  if (!isDeepStrictEqual({ ...verified, updatedAt: a.updatedAt }, expected)) {
    return { complete: false, text: "HUB visar inte exakt den väntade versionen. Jag har stoppat här utan ett nytt skrivförsök." };
  }
  const after = await followReport({ externalId: a.externalId, url: a.url, siteName: a.siteName, change }, read);
  const social = after.postId ? await checkSocialPost({ postId: after.postId, down, url: a.url, siteName: a.siteName,
    before: p?.before ?? "", after: p?.after ?? "" }, read) : null;
  const complete = after.complete || (after.atlasVerified && social?.verified === true);
  const closed = await status(read, row.reportId, complete && !down ? "resolved" : "reviewed", change).catch(() => false);
  return { complete: closed && complete, postId: after.postId, text:
    (down ? "Avpubliceringen är bekräftad i HUB." : "Jag har kontrollerat rättelsen i HUB.") +
    " " + after.atlas + " " + (social?.summary ?? after.social) + (!closed ? " Anmälans status i HUB behöver kontrolleras." : "") };
}

// Claim once before contacting HUB. The partial unique index serializes different
// reports about the same article even across workers. An interruption is not retried.
const unknown: Outcome = { complete: false, text: "Kontrollen avbröts. Utfallet är obekräftat. Kontrollera HUB, Atlas och Facebook innan ett nytt försök." };

async function handle(app: AppContext, run: RunRow, row: Case, input: ReportInput, read: Read, model: Review, since: number) {
  const found = await locateReport(input, since, read);
  if (!found) return notify(app, run, row, "Jag kan inte koppla felanmälan till en unik post i HUB. Kan du kontrollera vilken artikel den gäller? ");
  let linked: Case | undefined;
  try {
    [linked] = await app.db.update(reportCases).set({ reportId: found.id }).where(and(
      eq(reportCases.id, row.id), eq(reportCases.phase, "received"))).returning();
  } catch (error) {
    const [existing] = await app.db.select().from(reportCases).where(and(eq(reportCases.ownerId, row.ownerId),
      eq(reportCases.reportId, found.id)));
    if (!existing || existing.id === row.id) throw error;
    await updateCase(app, row, "duplicate", row.payload);
    return;
  }
  if (!linked) return;
  if (!open(found.status)) {
    await updateCase(app, linked, "done", { ...row.payload, result: "Anmälan är redan behandlad i HUB." });
    return;
  }
  const state = await current(read, found.id);
  if (!state || state.reportHash !== sha256(JSON.stringify(found))) {
    return notify(app, run, linked, "HUB har ändrats eller artikeln är redan avpublicerad. Kontrollera anmälan och eventuell delning. ");
  }
  const { description, sourceUrls, ...snapshot } = state;
  const a = snapshot.article;
  const assessment = await assessReport({ title: a.title, content: a.content, excerpt: a.excerpt,
    url: a.url, sourceUrls, description: description.replace(/\S+@\S+/gu, "[e-post]") }, read, model);
  const payload = { ...row.payload, snapshot, assessment, concern: subject(description) };
  const [ready] = await app.db.update(reportCases).set({ articleId: a.id, payload, updatedAt: new Date() })
    .where(and(eq(reportCases.id, row.id), eq(reportCases.phase, "received"))).returning();
  if (!ready) return;
  if (row.payload.reviewOnly) {
    const card = reviewCard(a, assessment, description);
    return notify(app, run, ready, card.text, card.decision);
  }
  if (assessment.verdict === "uncertain") {
    return notify(app, run, ready, explanation(a, assessment, payload.concern), choices(a, assessment));
  }
  const choice = assessment.verdict === "correct" ? "apply" : "leave";
  const [writer] = await updateCase(app, ready, "applying", { ...payload, choice });
  if (!writer) return;
  const outcome = await execute(writer, choice, read).catch(() => unknown);
  const [done] = await updateCase(app, writer, outcome.complete ? "done" : "followup",
    { ...writer.payload, result: outcome.text, postId: outcome.postId });
  if (!outcome.complete && done) await notify(app, run, done, "**" + heading(a) + "** · " + outcome.text + "\n\n");
}

async function finishChoice(app: AppContext, row: Case, outcome: Outcome) {
  const message = await app.db.transaction(async tx => {
    const [changed] = await tx.update(reportCases).set({ phase: outcome.complete ? "done" : "attention",
      payload: { ...row.payload, result: outcome.text, postId: outcome.postId }, updatedAt: new Date() })
      .where(and(eq(reportCases.id, row.id), eq(reportCases.phase, "applying"))).returning();
    if (!changed?.messageId) return;
    const [m] = await tx.select().from(messages).where(eq(messages.id, changed.messageId)).for("update");
    if (!m?.reportDecision) return;
    const [updated] = await tx.update(messages).set({
      reportDecision: { ...m.reportDecision, result: outcome.text }, updatedAt: new Date(),
    }).where(eq(messages.id, m.id)).returning();
    return updated;
  });
  if (message) publishMessageCompleted(app, { id: row.botId, ownerId: row.ownerId }, message);
  return message?.reportDecision;
}

export async function processReports(app: AppContext, run: RunRow, grant: ReportMandate, inputs: ReportInput[], read: Read, model: Review) {
  const active = await reportGrant(app.db, run, grant.ownerId);
  if (!active || active.since !== grant.since || active.mode !== grant.mode) throw Error("Inaktiv felbevakning.");
  const since = reviewStart(active);
  const { ownerId, routineId, botId } = grant;
  const channel = grant.binding.split(":")[2];
  const pending: { row: Case; input: ReportInput }[] = [];
  // Commit every receipt before any connector or provider call, including a batch
  // with several independent reports in the same second.
  for (const input of inputs) {
    const link = "https://app.slack.com/archives/" + channel + "/p" + input.ts.replace(".", "");
    if (link !== input.link || !/^\d{10}\.\d{6}$/u.test(input.ts) || Number(input.ts) * 1000 < since) continue;
    const [row] = await app.db.insert(reportCases).values({ botId, ownerId, routineId, runId: run.id,
      sourceKey: channel + ":" + input.ts, phase: "received", payload: { link, since: grant.since,
        ...(active.mode === "review" ? { reviewOnly: true } : {}) } })
      .onConflictDoNothing().returning();
    if (row) pending.push({ row, input });
  }
  for (const { row, input } of pending) {
    try {
      await handle(app, run, row, input, read, model, since);
    } catch {
      await notify(app, run, row, "Jag kunde inte slutföra kontrollen av felanmälan. Kontrollera artikel och källa innan du går vidare. ");
    }
  }
  // Recover also on empty backup checks. No reissuing a write whose response was lost.
  const interrupted = await app.db.select().from(reportCases).where(and(eq(reportCases.ownerId, ownerId),
    eq(reportCases.botId, botId), eq(reportCases.routineId, routineId),
    inArray(reportCases.phase, ["received", "applying", "followup"]),
    lt(reportCases.updatedAt, new Date(Date.now() - 10 * 60_000)))).limit(50);
  for (const row of interrupted) {
    if (row.messageId && row.phase === "applying") await finishChoice(app, row, unknown);
    else await notify(app, run, row, (row.payload.result ?? unknown.text) + "\n\n");
  }
}

export async function decideReport(app: AppContext, ownerId: string, botId: string, messageId: string, choice: string, instruction?: string) {
  const custom = instruction?.trim();
  if (choice === "other" ? !custom || custom.length > 1500 : instruction !== undefined) throw badRequest("Kontrollera din instruktion.");
  const claimed = await app.db.transaction(async tx => {
    const [entry] = await tx.select({ row: reportCases, run: runs }).from(reportCases)
      .innerJoin(runs, eq(runs.id, reportCases.runId)).innerJoin(bots, eq(bots.id, reportCases.botId))
      .where(and(eq(reportCases.messageId, messageId), eq(reportCases.botId, botId), eq(reportCases.ownerId, ownerId),
        eq(bots.ownerId, ownerId), eq(bots.archived, false), eq(runs.botId, botId))).for("update", { of: reportCases });
    if (!entry) throw notFound("Ärendet");
    const { row, run } = entry;
    const [m] = await tx.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.senderBotId, botId),
      eq(messages.threadId, run.threadId), eq(messages.runId, run.id))).for("update");
    const decision = m?.reportDecision;
    if (!decision || !decision.options.some(o => o.id === choice)) throw badRequest("Ogiltigt val.");
    if (decision.selected) {
      if (decision.selected !== choice || (custom && row.payload.instructionHash !== sha256(custom)))
        throw badRequest("Beslutet är redan fattat.");
      return { decision };
    }
    const grant = await reportGrant(tx, run, ownerId);
    if (!grant || grant.since !== row.payload.since || row.phase !== "waiting" || !row.payload.snapshot ||
        row.routineId !== grant.routineId) throw badRequest("Ärendet eller mandatet har ändrats.");
    if (grant.mode === "review" || row.payload.reviewOnly) {
      if (grant.mode !== "review" || !row.payload.reviewOnly || !row.reportId ||
          row.articleId !== row.payload.snapshot.article.id || !["apply", "leave", "other"].includes(choice) ||
          run.threadId !== await privateThreadId(tx, botId)) throw badRequest("Det här ärendet behöver granskas på nytt.");
      if (choice === "leave") {
        const result = "Artikeln står kvar. Ärendet är avslutat i Stringer utan ändring i HUB.";
        await tx.update(reportCases).set({ phase: "done", updatedAt: new Date(), payload: { ...row.payload, choice, result } })
          .where(eq(reportCases.id, row.id));
        const [preview] = await tx.update(messages).set({ reportDecision: { ...decision, selected: choice, result }, updatedAt: new Date() })
          .where(eq(messages.id, messageId)).returning();
        return { decision: preview!.reportDecision!, preview };
      }
      const [person] = await tx.select().from(users).where(eq(users.id, ownerId));
      const [bot] = await tx.select().from(bots).where(and(eq(bots.id, botId), eq(bots.ownerId, ownerId)));
      const version = z.string().datetime({ offset: true }).safeParse(row.payload.snapshot.article.updatedAt);
      if (!person || !bot || !version.success) throw badRequest("Kan inte kontrollera artikelversionen.");
      // Other is the owner's own decision. Never append the factual correction
      // conditions to it. The engine resolves the case separately by run id.
      const text = custom ?? (
        "HUB-anmälan " + row.reportId + ", artikel " + row.articleId + " (version " + version.data + "). " +
        "Ändra enligt felanmälan. Kontrollera mot originalkällan och rätta bara den styrkta sakuppgiften i denna artikel enligt kortet. Läs tillbaka, kontrollera även om samma fel finns på Facebook och rapportera kort. Inga andra ändringar." +
        " Läs först anmälan och artikeln i HUB. Om ärendet redan är hanterat, versionen ändrats eller källan inte räcker, ändra inget och återkom med ett konkret förslag.");
      return { request: { run, row, person, bot, text, card: decision, grant } };
    }
    if (choice === "draft") {
      if (decision.draft) return { decision };
      const a = row.payload.snapshot.article;
      const patch = row.payload.assessment?.patch;
      const draft = "Hej! Vi kontrollerar en uppgift i ”" + simple(a.title) + "” (" + a.url + "). " +
        (patch ? "Kan ni bekräfta om uppgiften ”" + patch.before + "” stämmer? " :
          "Kan ni bekräfta " + row.payload.concern + "? ") +
        "Skicka gärna originalunderlaget och ange vilket datum det gäller. Tack!";
      const [preview] = await tx.update(messages).set({ reportDecision: { ...decision, draft }, updatedAt: new Date() })
        .where(eq(messages.id, messageId)).returning();
      return { decision: preview!.reportDecision!, preview };
    }
    const [writer] = await tx.update(reportCases).set({ phase: "applying", updatedAt: new Date(),
      payload: { ...row.payload, choice } }).where(eq(reportCases.id, row.id)).returning();
    const [message] = await tx.update(messages).set({ reportDecision: { ...decision, selected: choice }, updatedAt: new Date() })
      .where(eq(messages.id, messageId)).returning();
    return { writer: writer!, message: message!, run, grant };
  });
  if (claimed.decision) {
    if (claimed.preview) publishMessageCompleted(app, { id: botId, ownerId }, claimed.preview);
    return { decision: claimed.decision };
  }
  if (claimed.request) {
    const { run, row, person, bot, text, card, grant } = claimed.request;
    if (choice === "apply" || (custom && reportTakedown(custom))) {
      const read = reportTools(app, run, grant, AbortSignal.timeout(30_000));
      const fresh = await current(read, row.reportId!).catch(() => {
        throw badRequest("Kunde inte kontrollera artikelversionen i HUB. Försök igen om en stund.");
      });
      if (!fresh || !row.payload.snapshot || fresh.reportHash !== row.payload.snapshot.reportHash ||
          !isDeepStrictEqual(fresh.article, row.payload.snapshot.article)) {
        throw badRequest("Artikeln eller anmälan har ändrats. Inget har skrivits över. Välj Övrigt för en ny granskning.");
      }
    }
    const decision = { ...card, selected: choice, result: "" };
    const started = await app.engine.handleUserMessage(person, bot, { text, replyToId: messageId }, async (tx, decisionRunId, queued) => {
      const result = (queued ? "Uppdraget lades i kö." : "Ditt uppdrag har skickats.") + " Du får besked i botens chatt.";
      decision.result = result;
      const currentGrant = await reportGrant(tx, run, ownerId);
      if (currentGrant?.mode !== "review" || currentGrant.since !== row.payload.since)
        throw badRequest("Granskningen har ändrats.");
      const [accepted] = await tx.update(reportCases).set({ phase: "done", updatedAt: new Date(), payload: {
        ...row.payload, choice, result, ...(custom ? { instructionHash: sha256(custom), decisionRunId } : {}),
      } }).where(and(eq(reportCases.id, row.id), eq(reportCases.phase, "waiting"), eq(reportCases.messageId, messageId))).returning();
      if (!accepted) throw badRequest("Beslutet är redan fattat.");
      const [updated] = await tx.update(messages).set({ reportDecision: decision, updatedAt: new Date() })
        .where(and(eq(messages.id, messageId), eq(messages.senderBotId, botId), eq(messages.runId, run.id))).returning();
      if (!updated) throw notFound("Ärendet");
    });
    if (!decision.result || started.steered) throw badRequest("Kunde inte spara ett eget uppdrag.");
    const [updated] = await app.db.select().from(messages).where(eq(messages.id, messageId));
    if (updated) publishMessageCompleted(app, { id: botId, ownerId }, updated);
    return { decision };
  }
  const { writer, message, run, grant } = claimed;
  publishMessageCompleted(app, { id: botId, ownerId }, message);
  const outcome = await execute(writer, choice, reportTools(app, run, grant, AbortSignal.timeout(90_000))).catch(() => unknown);
  const decision = await finishChoice(app, writer, outcome);
  if (!decision) throw badRequest("Kontrollera ärendets aktuella status.");
  return { decision };
}
