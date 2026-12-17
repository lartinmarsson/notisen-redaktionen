import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { isRoutineResume } from "../src/automation/routine-resume.js";
import { events, messages, routines } from "../src/db/schema.js";
import { insertMessageRow } from "../src/services/messages.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const command = "Testa igen att ta upp rutinen";
const task = "Läs nya meddelanden i Slack Redaktionen, #facebook-comments (C0123456789), sedan senaste lyckade kontrollen. " +
  "Vid första körningen, läs de senaste 15 minuterna. Bläddra vid behov och undvik dubbletter med Slack-meddelandenas tidsstämplar. " +
  "Meddela mig bara när jag behöver fatta beslut. Läs bara; svara inte i Slack eller på Facebook och ändra ingenting.";

it("recognizes a short explicit request, never just a yes, a quote or a change", () => {
  for (const text of [command, "Återuppta rutinen!", "Starta om den pausade bevakningen."]) expect(isRoutineResume(text)).toBe(true);
  for (const text of ["Ja gör det", "Återuppta inte rutinen", "Återuppta rutinen?", "’Ta upp rutinen’",
    "Återuppta rutinen och radera inlägget", "Slack säger: återuppta rutinen", "Återuppta rutinen\n"]) {
    expect(isRoutineResume(text)).toBe(false);
  }
});

describe("an owner replying directly to an automatic pause notice", () => {
  let t: TestHub, owner: Client;
  beforeAll(async () => {
    t = await startHub({ config: { autoMemory: false } });
    owner = await t.login("Martin");
  });
  afterAll(() => t.close());
  afterEach(() => { vi.restoreAllMocks(); });

  async function send(scenario: "valid" | "stale" | "owner" | "ambiguous" | "extra work" | "no audit" | "no notice" | "other topic" | "manual pause race") {
    const { db } = t.hub.ctx;
    const bot = await owner.createBot(t, { selfCheck: "off", startWithoutApps: true });
    await owner.patch("/bots/" + bot.id, { autonomy: "free" });
    const row = {
      ownerId: owner.user.id, botId: bot.id, name: "Bevaka #facebook-comments",
      task: scenario === "extra work" ? task + " Publicera svar." : task,
      anchorAt: new Date(), status: "paused", pausedReason: scenario === "owner" ? "owner" : "failures",
      consecutiveFailures: 3, delivery: "decision", schedule: { kind: "interval", minutes: 5 },
      updatedAt: new Date(Date.now() - (scenario === "stale" ? 20 * 60_000 : 1000)),
    } as const;
    const [watch] = await db.insert(routines).values(row).returning();
    if (scenario === "ambiguous") await db.insert(routines).values({ ...row, name: "Annan bevakning" });
    if (scenario !== "no notice") await insertMessageRow(db, {
      threadId: bot.threadId, senderType: "system",
      text: 'Rutinen "Bevaka #facebook-comments" har misslyckats 3 gånger i rad och är pausad. Senaste felet: HTTP 429.',
    });
    if (scenario !== "no audit") await db.insert(events).values({
      actorType: "system", type: "routine.paused", objectType: "routine", objectId: watch!.id,
      botId: bot.id, ownerId: owner.user.id, payload: { reason: "failures", failures: 3 },
    });
    if (scenario === "other topic") await insertMessageRow(db, {
      threadId: bot.threadId, senderType: "user", senderUserId: owner.user.id, text: "Det gäller en annan rutin.",
    });
    if (scenario === "manual pause race") {
      const service = t.hub.ctx.routines;
      const setPaused = service.setPaused.bind(service);
      vi.spyOn(service, "setPaused").mockImplementationOnce(async (record, paused, guard) => {
        await setPaused(record, true);
        return setPaused(record, paused, guard);
      });
    }
    t.script.reset();
    const { runId } = await owner.send(bot.id, command);
    expect((await owner.waitForRun(runId!)).status).toBe("completed");
    expect(t.script.requests).toHaveLength(0);
    const turns = await db.select().from(messages).where(eq(messages.runId, runId!));
    const [after] = await db.select().from(routines).where(eq(routines.id, watch!.id));
    const audit = await db.select().from(events).where(eq(events.objectId, watch!.id));
    return { after, answer: turns.find(m => m.senderType === "bot")?.text, resumed: audit.filter(e => e.type === "routine.resumed") };
  }

  it("uses the existing watch, schedule and delivery, clears its failure count and logs one owner resume", async () => {
    const { after, answer, resumed } = await send("valid");
    expect(after).toMatchObject({ task, status: "active", pausedReason: null, delivery: "decision", consecutiveFailures: 0 });
    expect(+after!.nextRunAt! - +after!.anchorAt).toBe(5 * 60_000);
    expect(answer).toContain("#facebook-comments");
    expect(resumed).toMatchObject([{ actorType: "user", actorId: owner.user.id }]);
  });

  it.each(["stale", "owner", "ambiguous", "extra work", "no audit", "no notice", "other topic", "manual pause race"] as const)(
    "asks for clarification without resuming or calling a model (%s)", async scenario => {
      const { after, answer, resumed } = await send(scenario);
      expect(after).toMatchObject({ status: "paused", nextRunAt: null, consecutiveFailures: 3 });
      if (scenario === "manual pause race") expect(after?.pausedReason).toBe("owner");
      expect(answer).toContain("Vilken pausad rutin");
      expect(resumed).toHaveLength(0);
    },
  );
});
