import type { toolCalls } from "../db/schema.js";
import type { Invocation } from "./gateway.js";
import { followupReasons } from "./news-reasons.js";

type Receipt = typeof toolCalls.$inferSelect.editorial;
type Scope = Pick<Invocation, "ownerId" | "botId" | "exchange" | "newsEditorId" | "newsScoped" | "humanSourceMessageId" | "collect">;

// Keep only the identity from a server-confirmed refusal. This is a short-lived
// hint for the same watch, never a grant or a reason to block another call.
export class NewsFollowups {
  private readonly missing = new Map<string, { watch: string; until: number }>();

  refused(inv: Scope, connector: string, article: unknown, reason: string) {
    const link = inv.exchange;
    if (reason !== followupReasons.prior || !inv.newsScoped || inv.collect || inv.humanSourceMessageId ||
        link?.kind !== "handoff" || link.crossOwner || link.askerOwnerId !== inv.ownerId ||
        typeof article !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(article)) return;
    const key = JSON.stringify([inv.ownerId, connector, inv.botId, article]);
    this.missing.delete(key);
    if (this.missing.size >= 256) this.missing.delete(this.missing.keys().next().value!);
    this.missing.set(key, { watch: link.askerBotId, until: Date.now() + 24 * 60 * 60_000 });
  }

  onReceipt(inv: Scope, connector: string, ref: Receipt) {
    if (!ref || ref.site !== "riks" || ref.ownerId !== inv.ownerId || !this.missing.size) return;
    if (ref.action === "publish" || ref.action === "update") {
      this.missing.delete(JSON.stringify([inv.ownerId, connector, inv.botId, ref.article]));
      return;
    }
    if (!inv.newsScoped || !inv.newsEditorId || inv.collect || inv.exchange || inv.humanSourceMessageId ||
        ref.action !== "inspect" || !ref.linkHash) return;
    const key = JSON.stringify([inv.ownerId, connector, inv.newsEditorId, ref.article]);
    const previous = this.missing.get(key);
    if (!previous || previous.watch !== inv.botId) return;
    if (previous.until <= Date.now()) {
      this.missing.delete(key);
      return;
    }
    return "Tidigare uppföljning av just den här artikeln stoppades eftersom redaktörens publiceringskvitto saknades.";
  }
}
