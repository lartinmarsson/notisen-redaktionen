import type { AppContext } from "../context.js";
import { findBot, privateThreadId } from "../services/bots.js";
import { insertMessageRow, publishMessageCreated } from "../services/messages.js";
import { MAX_CONSECUTIVE_FAILURES } from "./routines.js";

/**
 * R-05 for webhooks and board triggers (as for routines and connector triggers): after MAX_CONSECUTIVE_FAILURES
 * failed runs in a row the trigger was paused. The owner learns it from a line in the bot's thread and a notification.
 */
export async function tellPausedAfterFailures(
  app: AppContext,
  p: { botId: string; ownerId: string; what: string; error: string | null },
): Promise<void> {
  const error = p.error?.trim() || "okänt";
  const bot = await findBot(app.db, p.botId);
  if (bot) {
    const threadId = await privateThreadId(app.db, bot.id);
    const message = await insertMessageRow(app.db, {
      threadId,
      senderType: "system",
      text: `${p.what} har misslyckats ${MAX_CONSECUTIVE_FAILURES} gånger i rad och är pausad. Senaste felet: ${error} Återuppta den under Automationer när felet är åtgärdat.`.slice(0, 1000),
    });
    publishMessageCreated(app, bot, message);
  }
  await app.notifications
    .notify({
      userId: p.ownerId,
      kind: "trigger_paused",
      botId: p.botId,
      title: `${p.what} är pausad`,
      body: `Den har misslyckats ${MAX_CONSECUTIVE_FAILURES} gånger i rad. Senaste felet: ${error}`,
      link: { type: "bot", id: p.botId },
    })
    .catch((err) => console.error("notify trigger_paused failed", err));
}
