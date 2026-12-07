import { BUDGET_WARNING_SHARE } from "@redaktionen/shared";
import { and, eq, isNull, ne, or } from "drizzle-orm";
import type { AppContext } from "../context.js";
import { bots } from "../db/schema.js";
import { stockholmDate } from "../lib/time.js";
import { logActivity } from "./activity.js";
import { spentTodayUsd } from "./bots.js";
import type { BotRow } from "./serialize.js";

/**
 * G-12 (milestone 8 step B): the owner hears about a bot's daily budget — once per bot and Stockholm day when
 * the budget stops work (`budget_reached`, always on) and once when the bot has used BUDGET_WARNING_SHARE of it
 * (`budget_warning`, can be turned off). "Once" is a conditional update of the bot's day column, so two runs
 * that hit the limit at the same moment notify one time. The link opens the bot, where the budget is set.
 */

const usd = (n: number) => n.toFixed(2).replace(".", ",");

/** Sets `column` to today unless it already is; true for the one caller that changed it. */
async function claimDay(app: AppContext, botId: string, column: "budgetNotifiedOn" | "budgetWarnedOn"): Promise<boolean> {
  const today = stockholmDate(app.clock.now());
  const col = bots[column];
  const [row] = await app.db
    .update(bots)
    .set(column === "budgetNotifiedOn" ? { budgetNotifiedOn: today } : { budgetWarnedOn: today })
    .where(and(eq(bots.id, botId), or(isNull(col), ne(col, today))))
    .returning({ id: bots.id });
  return !!row;
}

/** The daily budget stopped work (a new task, a run mid-way, a routine or a trigger); `blocked` says which. */
export async function notifyBudgetReached(app: AppContext, bot: BotRow, blocked: string): Promise<void> {
  if (bot.dailyBudgetUsd === null) return;
  if (!(await claimDay(app, bot.id, "budgetNotifiedOn"))) return;
  const spent = await spentTodayUsd(app.db, bot.id);
  await logActivity(app.db, {
    actorType: "system",
    type: "budget.notified",
    objectType: "bot",
    objectId: bot.id,
    botId: bot.id,
    ownerId: bot.ownerId,
    payload: { kind: "budget_reached", dailyBudgetUsd: bot.dailyBudgetUsd, spentTodayUsd: spent, blocked },
  });
  await app.notifications.notify({
    userId: bot.ownerId,
    kind: "budget_reached",
    botId: bot.id,
    title: `${bot.name} har nått sin dagsbudget`,
    body: `${bot.name} har kostat ${usd(spent)} USD i dag, vilket är dagsbudgeten på ${usd(bot.dailyBudgetUsd)} USD. Inga nya uppdrag körs förrän i morgon (svensk tid) eller tills du höjer budgeten i botens inställningar.`,
    link: { type: "bot", id: bot.id },
  });
}

/** After a cost was added: warns once per day when today's spend has passed the warning share (but not the budget). */
export async function checkBudgetWarning(app: AppContext, bot: BotRow): Promise<void> {
  const budget = bot.dailyBudgetUsd;
  if (budget === null || budget <= 0) return;
  const today = stockholmDate(app.clock.now());
  if (bot.budgetWarnedOn === today || bot.budgetNotifiedOn === today) return;
  const spent = await spentTodayUsd(app.db, bot.id);
  if (spent < budget * BUDGET_WARNING_SHARE || spent >= budget) return;
  if (!(await claimDay(app, bot.id, "budgetWarnedOn"))) return;
  const share = Math.round(BUDGET_WARNING_SHARE * 100);
  await logActivity(app.db, {
    actorType: "system",
    type: "budget.notified",
    objectType: "bot",
    objectId: bot.id,
    botId: bot.id,
    ownerId: bot.ownerId,
    payload: { kind: "budget_warning", dailyBudgetUsd: budget, spentTodayUsd: spent, share: BUDGET_WARNING_SHARE },
  });
  await app.notifications.notify({
    userId: bot.ownerId,
    kind: "budget_warning",
    botId: bot.id,
    title: `${bot.name} har använt ${share} % av dagsbudgeten`,
    body: `${bot.name} har kostat ${usd(spent)} av ${usd(budget)} USD i dag. När budgeten är slut startas inga nya uppdrag förrän i morgon (svensk tid). Du kan höja budgeten i botens inställningar.`,
    link: { type: "bot", id: bot.id },
  });
}
