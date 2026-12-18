import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { connectorTools, toolCalls } from "../db/schema.js";
import { sha256 } from "../lib/crypto.js";
import type { Invocation } from "./gateway.js";
import { ownerDelegation } from "./owner-delegation.js";
import { articleLinks } from "./relay-history.js";
import { relayPost } from "./relay-removal.js";
import { ToolError, ToolRefusal, type RegisteredTool, type ToolContext } from "./types.js";
import { editorialReceipt } from "./editorial.js";
import { picturePost, withOriginalLayout } from "../automation/picture-review.js";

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

// Distinguish an owner-directed photo replacement from a request for advice,
// a different article edit or a proposal quoted in the handoff.
export function facebookPictureOrder(order: string, task: string) {
  const clean = (s: string) => s.normalize("NFC").toLowerCase().trim().replace(/\s+/gu, " ");
  const owner = clean(order).replace(/^(?:ja[,.!]? |snälla |kan du |jag vill att du )+/u, "");
  const peer = clean(task).split("underlag:")[0]!.replace(/[“”"«»][^“”"«»]*[“”"«»]/gu, "");
  const cancel = /(?<!\p{L})(?:inte|ej|nej|inget|ingen|avvakta|vänta|ångra|avbryt|låt bli|låt stå|behåll bilden|förslag|föreslå|aldrig|om|ifall|kanske|eller|först|senare|innan|kan vi|exempel|kontrollera bara|utan att)(?!\p{L})/u;
  const change = /(?:byt|ersätt|ändra|uppdatera) (?:ut )?(?:även |också )?(?:bild(?:en)?|foto(?:t)?|facebook-?bild(?:en)?|fb-?bild(?:en)?)(?!\p{L})/u;
  const fb = /(?<!\p{L})(?:facebook|fb)(?:-?(?:bild|foto|inlägg)\p{L}*)?(?!\p{L})/u;
  const direct = /(?:byt|ersätt|ändra|uppdatera) (?:ut )?(?:(?:även|också|på|i|bilden|bild|fotot?|det|befintliga|samma|till|den|för|inlägget) ){0,7}(?:facebook|fb)(?:-?(?:bild|foto|inlägg)\p{L}*)?(?!\p{L})/u;
  const both = /(?:samt|och) (?:även |också )?(?:(?:på|i) )?(?:facebook|fb)(?!\p{L})/u;
  return !/[<>“”"«»\p{Cf}]/u.test(owner) && !cancel.test(owner) &&
    (!owner.includes("?") || /^kan du [^?]+\?$/u.test(clean(order))) &&
    change.test(owner) && /^(?:byt|ersätt|ändra|uppdatera|be (?:rille|relay) )/u.test(owner) &&
    (direct.test(owner) || both.test(owner)) && change.test(peer) && fb.test(peer) &&
    !/(?:byt inte|inte byt|ändra inte|gör inget|avbryt|avvakta|behåll bilden|föreslå bara|låt stå|bara kontrollera)/u.test(peer);
}

async function verifiedPhoto(app: AppContext, inv: Invocation, ctx: ToolContext) {
  const source = await ownerDelegation(app.db, inv, facebookPictureOrder);
  if (!source) return;
  const editor = inv.exchange!.askerBotId;
  const changes = await app.db.select({ ref: toolCalls.editorial, connector: toolCalls.connectorId })
    .from(toolCalls).where(and(eq(toolCalls.runId, source.runId), eq(toolCalls.botId, editor),
      eq(toolCalls.outcome, "ok"), isNotNull(toolCalls.editorial)));
  const hub = changes.filter(r => r.ref?.ownerId === inv.ownerId && r.ref.site === "hub");
  const writes = hub.filter(r => r.ref?.action !== "inspect");
  const change = writes[0];
  const ref = change?.ref;
  if (writes.length !== 1 || !change?.connector || !ref?.imageHash || ref.action !== "update" ||
      !hub.some(r => r.ref?.action === "inspect" && r.ref.article === ref.article && r.connector === change.connector && r.ref.linkHash)) return;
  // Ralle may not have had time to reread HUB when he asked Rille.
  // Read only the changed article through the same editor's verified connection.
  const reader = await app.connectors.resolveForBot(editor, inv.ownerId, "hub__article");
  if (!reader || reader.needsAuth || reader.refusal || reader.tool.connector?.editorial !== "hub.inspect" ||
      reader.connector.id !== change.connector || reader.tool.toolClass !== "read" || reader.tool.categories.length) return;
  const rule = await app.gateway.effectiveRule(editor, reader.tool);
  if (!rule.enabled || rule.rule !== "allow") return;
  const args = { article: ref.article };
  const out = await reader.tool.execute(args, { ...ctx, caseRead: true, botId: editor, runId: source.runId });
  const raw = typeof out === "string" ? out : out.text;
  const saved = editorialReceipt("hub.inspect", args, raw, inv.ownerId);
  if (saved?.imageHash !== ref.imageHash || !saved.linkHash || saved.article !== ref.article ||
      !hub.some(r => r.ref?.article === saved.article && r.ref.linkHash === saved.linkHash && r.connector === change.connector)) return;
  const image: string = JSON.parse(raw).article.imageUrl;
  return { hash: saved.linkHash, image };
}

function photoState(raw: string, postId: string, hash: string) {
  const content = matchingPost(raw, postId, hash);
  if (content === undefined) return;
  const { post } = JSON.parse(raw);
  const fb = post.platforms[0];
  const bound = picturePost({ post }, { id: postId, site: fb.accountId.slug, platform: fb.platformPostId, account: fb.accountId._id });
  return { image: bound.image, identity: sha256(JSON.stringify([content, bound.url, fb.platformPostId,
    fb.accountId._id, post.firstComment, fb.platformSpecificData?.firstComment, post.link])) };
}

const editing = new Set<string>();
const uncertain = "Ändringen kunde inte bekräftas i Relay. Kontrollera inlägget innan ett nytt försök.";
export function checkedFacebookEdit(app: AppContext, inv: Invocation, tool: RegisteredTool): RegisteredTool {
  const connectorId = tool.connector!.id;
  return { ...tool, execute: async (args, ctx) => {
    const { postId, imageUrl } = args;
    const photo = tool.connector!.relay === "replace_post_image";
    const content = typeof args.content === "string" ? args.content : "";
    if (typeof postId !== "string" || !/^[a-f0-9]{24}$/.test(postId) ||
        Object.keys(args).some(key => key !== "postId" && key !== (photo ? "imageUrl" : "content")) ||
        (photo ? typeof imageUrl !== "string" : !content.trim() || /(?:workspace(?:-base64)?:|https?:\/\/|www\.)/iu.test(content)))
      throw new ToolRefusal("Ange ett enda inlägg och enbart den ändring som beställts.");
    const key = connectorId + ":" + postId;
    if (editing.has(key) || editing.has(inv.runId)) throw new ToolRefusal("Rättelsen pågår redan.");
    editing.add(key);
    editing.add(inv.runId);
    try {
      const verified = photo ? await verifiedPhoto(app, inv, ctx) : undefined;
      const hash = photo ? verified?.hash : await correction(app, inv, content);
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
        const raw = typeof out === "string" ? out : out.text;
        if (photo) return photoState(raw, postId, hash);
        const text = matchingPost(raw, postId, hash);
        return text === undefined ? undefined : { image: "", identity: text.trim() };
      };
      const before = await read();
      if (before === undefined) throw new ToolRefusal("Facebook-sidan och inläggets länk kunde inte kopplas till den rättade artikeln.");
      const rendered = verified && withOriginalLayout(before.image, verified.image);
      if (photo && (!rendered || (imageUrl !== rendered && imageUrl !== verified?.image)))
        throw new ToolRefusal("Bilden måste vara samma som på den uppdaterade artikeln i HUB.");
      if (photo ? before.image === rendered : before.identity === content.trim()) return "Inlägget är redan rättat i Relay.";
      const [attempted] = await app.db.select({ id: toolCalls.id }).from(toolCalls).where(and(
        eq(toolCalls.runId, inv.runId), eq(toolCalls.connectorId, connectorId), eq(toolCalls.tool, tool.name),
        inArray(toolCalls.outcome, ["ok", "error", "aborted"]))).limit(1);
      if (attempted) throw new ToolRefusal(uncertain);
      const current = await app.connectors.resolveForBot(inv.botId, inv.ownerId, tool.name);
      const rule = current && await app.gateway.effectiveRule(inv.botId, current.tool);
      if (!current || current.refusal || current.needsAuth || !rule?.enabled || rule.rule !== "allow" ||
          current.tool.connector?.id !== connectorId || current.tool.connector.relay !== tool.connector!.relay ||
          current.tool.connector.reviewedHash !== tool.connector!.reviewedHash ||
          (photo ? !await ownerDelegation(app.db, inv, facebookPictureOrder) : await correction(app, inv, content) !== hash))
        throw new ToolRefusal("Uppdraget eller kopplingen har ändrats under kontrollen.");
      inv.signal.throwIfAborted();
      try {
        await current.tool.execute(photo ? { postId, imageUrl: rendered } : { postId, content }, ctx);
      } catch (error) {
        if (inv.signal.aborted) throw error;
        // A timeout can follow a committed change. Read it back, never replay.
      }
      const after = await read().catch(() => undefined);
      inv.signal.throwIfAborted();
      if (photo) {
        if (!after || after.image !== rendered || after.identity !== before.identity) throw new ToolError(uncertain);
        return "Relay visar samma bild som HUB på det befintliga Facebookinlägget. Text och länk är oförändrade.";
      }
      if (after?.identity !== content.trim()) throw new ToolError(uncertain);
      return "Den rättade texten är verifierad på samma Facebook-inlägg i Relay.";
    } finally {
      editing.delete(key);
      editing.delete(inv.runId);
    }
  } };
}
