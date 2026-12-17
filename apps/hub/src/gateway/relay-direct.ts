import { and, eq } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { connectors, connectorTools } from "../db/schema.js";
import type { Invocation } from "./gateway.js";
import { removalReceipts, removalRequest } from "./relay-removal.js";
import { wrapToolResult } from "./wrap.js";

// Only an imperative with an explicit Relay id. Leave questions, bare ids,
// indirect references and compound instructions to the regular conversation.
export function directRemovalId(text: string): string | undefined {
  const request = removalRequest(text);
  if (request?.type !== "post" || !/relay[ -]?id/iu.test(text) || /^kan du /iu.test(text.trim())) return;
  return request.value;
}

export async function removeByOwnerId(app: AppContext, base: Omit<Invocation, "call">, id: string, choiceId?: string) {
  const [pin, extra] = await app.db.select({
    connectorId: connectors.id, name: connectorTools.modelName, hash: connectorTools.reviewedHash,
  }).from(connectors).innerJoin(connectorTools, eq(connectorTools.connectorId, connectors.id))
    .where(and(eq(connectors.url, "https://relay.notisen.se/mcp"), eq(connectors.kind, "remote"),
      eq(connectors.authMode, "user_secret"), eq(connectors.enabled, true), eq(connectorTools.available, true),
      eq(connectorTools.name, "unpublish_post"), eq(connectorTools.reviewed, true),
      eq(connectorTools.reviewedHash, connectorTools.contentHash))).limit(2);
  if (!pin?.hash || extra) return "Inget togs bort. Jag hittar ingen entydig granskad Relay-koppling.";
  base.signal.throwIfAborted();
  // The gateway re-resolves the tool with the bot's own access, checks the
  // original order in the database and verifies the target before AND after.
  const out = await app.gateway.invoke({ ...base, foundTools: [pin.name],
    relayRemoval: { connectorId: pin.connectorId, hash: pin.hash, choiceId },
    call: { id: "relay-remove-" + base.runId, name: pin.name, arguments: JSON.stringify({ postId: id, confirm: true }) },
  });
  base.signal.throwIfAborted();
  if (out.kind === "result") {
    for (const receipt of Object.values(removalReceipts)) {
      if (out.content === wrapToolResult(pin.name, receipt)) return receipt;
    }
  }
  // Never replay an uncertain write or pass external text through as a receipt.
  return "Jag kunde inte bekräfta borttagningen i Relay. Jag har inte gjort ett nytt försök. Du kan fråga om status för Relay-id " + id + ".";
}
