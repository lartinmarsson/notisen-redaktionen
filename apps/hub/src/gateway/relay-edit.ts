import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { connectorTools, toolCalls } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import type { Invocation } from "./gateway.js";
import { ownerDelegation } from "./owner-delegation.js";
import { articleLinks } from "./relay-history.js";
import { relayPost } from "./relay-removal.js";
import { ToolError, ToolRefusal, type RegisteredTool } from "./types.js";

// An ask_bot conversation is not a private owner chat. Bind this one
// operation to the live parent order and its independently verified article.
export function facebookEditOrder(order: string, task: string) {
  const normalize = (s: string) => s.normalize("NFC").toLowerCase().trim().replace(/\s+/g, " ");
  const owner = normalize(order);
  const peer = normalize(task).split("underlag:")[0]!;
  // The target must belong to the editing verb. "Ändra rubriken och
  // kontrollera Facebook" is a request to inspect, not to change a post.
  const edit = /(?:^|[\s,])(?:ändra|uppdatera|rätta|justera|korrigera|redigera) (?:(?:också|även|det|den|texten|inlägget|posten|på|i|för|artikeln och|samt|och|befintliga) ){0,6}(?:facebook|fb)(?=[\s,!?.-]|$)/u;
  const cancel = /(?:^|[\s,])(?:inte|nej|inget|ingen|ej|avvakta|vänta|ångra|avbryt|låt bli|förslag|aldrig|endast om|bara om|om du|ifall)(?=[\s,.!]|$)/u;
  const directive = owner.replace(/^(?:ja[,.!]? |snälla |kan du |jag vill att du )+/u, "");
  const request = peer.replace(/\bkl\.\s+(?=\d)/gu, "kl ").split(/[.!?]\s+/u)[0]!;
  return /^(?:ändra|uppdatera|rätta|justera|korrigera|redigera|be (?:rille|relay) )/u.test(directive) &&
    edit.test(directive) && !cancel.test(owner) &&
    !/[<>“”"»«\p{Cf}]/u.test(owner) && !/\b(?:om|eller|först|senare|ta bort|avpublicera|publicera)\b/u.test(owner) &&
    (!owner.includes("?") || /^kan du [^?]+\?$/.test(owner)) &&
    edit.test(request) && !cancel.test(request) &&
    !/(?:ändra inte|inte ändra|gör inget|avbryt|avvakta|ingen ändring|låt stå|bara kontrollera)/u.test(peer);
}

async function correction(app: AppContext, inv: Invocation, content: string) {
  const source = await ownerDelegation(app.db, inv, facebookEditOrder);
  if (!source) return;
  const rows = await app.db.select({ ref: toolCalls.editorial, connector: toolCalls.connectorId,
    at: toolCalls.createdAt, done: toolCalls.finishedAt })
    .from(toolCalls).where(and(eq(toolCalls.runId, source.runId), eq(toolCalls.botId, inv.exchange!.askerBotId),
      eq(toolCalls.outcome, "ok"), isNotNull(toolCalls.editorial))).orderBy(asc(toolCalls.createdAt));
  const hub = rows.filter(r => r.ref?.ownerId === inv.ownerId && r.ref.site === "hub");
  const changes = hub.filter(r => r.ref?.action !== "inspect");
  const change = changes.at(-1);
  if (!change?.done || !change.connector || !change.ref || changes.some(r => r.connector !== change.connector ||
      r.ref?.action !== "update" || r.ref.article !== change.ref?.article)) return;
  const checked = hub.filter(r => r.connector === change.connector && r.ref?.article === change.ref!.article &&
    r.ref?.action === "inspect" && r.at >= change.done!).at(-1);
  const { titleHash, excerptHash } = change.ref;
  if ((titleHash && titleHash !== checked?.ref?.titleHash) || (excerptHash && excerptHash !== checked?.ref?.excerptHash)) return;
  // An explicit replacement in the owner's words also applies to the
  // shorter social copy, even when it isn't a verbatim copy of the intro.
  const replacement = source.text.normalize("NFC").toLowerCase().match(
    /(?:står|stå|skriv|skriva) ([\p{L}\d-]+) i ?stället för ([\p{L}\d-]+)[.! ]*$/u);
  if (replacement) {
    const words = new Set(content.normalize("NFC").toLowerCase().match(/[\p{L}\d-]+/gu));
    if (!words.has(replacement[1]!) || words.has(replacement[2]!)) return;
  }
  return checked?.ref?.linkHash;
}

// Match the exact, live Facebook post, including its page and the full
// article URL. Never take the target from an exchange summary or headline.
export function matchingPost(text: string, id: string, hash: string): string | undefined {
  let data;
  try { data = JSON.parse(text); } catch { return; }
  const post = data?.post;
  const item = post?.platforms?.[0];
  if (typeof post?.content !== "string" || !item) return;
  const references = [post.link, post.firstComment, item.platformSpecificData?.firstComment, post.content]
    .filter(x => typeof x === "string").join("\n");
  const links = articleLinks(references);
  if (links?.length !== 1 || sha256(links[0]!) !== hash ||
      relayPost(text, id, { type: "statusArticle", value: links[0]! }) !== "live") return;
  return post.content;
}

const editing = new Set<string>();
const uncertain = "Textändringen kunde inte bekräftas i Relay. Kontrollera inlägget innan ett nytt försök.";
export function checkedFacebookEdit(app: AppContext, inv: Invocation, tool: RegisteredTool): RegisteredTool {
  const connectorId = tool.connector!.id;
  return { ...tool, execute: async (args, ctx) => {
    const { postId, content } = args;
    if (typeof postId !== "string" || !/^[a-f0-9]{24}$/.test(postId) || typeof content !== "string" ||
        !content.trim() || /(?:workspace(?:-base64)?:|https?:\/\/|www\.)/iu.test(content) ||
        Object.keys(args).some(key => key !== "postId" && key !== "content"))
      throw new ToolRefusal("För rättelsen behövs ett enda inlägg och ny text utan extra länkar.");
    const key = connectorId + ":" + postId;
    if (editing.has(key) || editing.has(inv.runId)) throw new ToolRefusal("Rättelsen pågår redan.");
    editing.add(key);
    editing.add(inv.runId);
    try {
      const hash = await correction(app, inv, content);
      if (!hash) throw new ToolRefusal("Jag saknar ett aktuellt beslut om Facebook och en återläst artikel från samma uppdrag.");
      const [reader] = await app.db.select({ name: connectorTools.modelName }).from(connectorTools)
        .where(and(eq(connectorTools.connectorId, connectorId), eq(connectorTools.name, "get_post")));
      const read = async () => {
        const found = reader && await app.connectors.resolveForBot(inv.botId, inv.ownerId, reader.name);
        const rule = found && await app.gateway.effectiveRule(inv.botId, found.tool);
        if (!found || found.refusal || found.needsAuth || found.tool.connector?.id !== connectorId ||
            found.tool.connector.relay !== "get_post" || found.tool.toolClass !== "read" || found.tool.categories.length ||
            !rule?.enabled || rule.rule !== "allow" || inv.skill?.askTools.includes(reader!.name))
          throw new ToolRefusal("Kunde inte läsa inlägget i Relay.");
        inv.signal.throwIfAborted();
        const out = await found.tool.execute({ postId }, { ...ctx, relayStatusRead: true });
        return matchingPost(typeof out === "string" ? out : out.text, postId, hash);
      };
      const before = await read();
      if (before === undefined) throw new ToolRefusal("Facebook-sidan och inläggets länk kunde inte kopplas till den rättade artikeln.");
      if (before.trim() === content.trim()) return "Rätt text finns redan i Relay. Ingen ändring behövdes.";
      const [attempted] = await app.db.select({ id: toolCalls.id }).from(toolCalls).where(and(
        eq(toolCalls.runId, inv.runId), eq(toolCalls.connectorId, connectorId), eq(toolCalls.tool, tool.name),
        inArray(toolCalls.outcome, ["ok", "error", "aborted"]))).limit(1);
      if (attempted) throw new ToolRefusal(uncertain);
      const current = await app.connectors.resolveForBot(inv.botId, inv.ownerId, tool.name);
      const rule = current && await app.gateway.effectiveRule(inv.botId, current.tool);
      if (!current || current.refusal || current.needsAuth || !rule?.enabled || rule.rule !== "allow" ||
          current.tool.connector?.id !== connectorId || current.tool.connector.relay !== "edit_published_post" ||
          current.tool.connector.reviewedHash !== tool.connector!.reviewedHash || await correction(app, inv, content) !== hash)
        throw new ToolRefusal("Uppdraget eller kopplingen har ändrats under kontrollen.");
      inv.signal.throwIfAborted();
      try {
        await current.tool.execute({ postId, content }, ctx);
      } catch (error) {
        if (inv.signal.aborted) throw error;
        // A timeout can follow a committed change. Read it back, never replay.
      }
      const after = await read().catch(() => undefined);
      inv.signal.throwIfAborted();
      if (after?.trim() !== content.trim()) throw new ToolError(uncertain);
      return "Den rättade texten är verifierad på samma Facebook-inlägg i Relay.";
    } finally {
      editing.delete(key);
      editing.delete(inv.runId);
    }
  } };
}
