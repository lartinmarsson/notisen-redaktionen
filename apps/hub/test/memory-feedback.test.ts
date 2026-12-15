import { expect, it } from "vitest";
import { activeNotesForBot } from "../src/services/memory.js";
import { CorrectionWindow } from "../src/services/memory-corrections.js";
import { memoryFeedback } from "../src/services/memory-feedback.js";
import type { MemoryRow } from "../src/services/serialize.js";
import { startHub } from "./support/harness.js";

function feedback() {
  const window = new CorrectionWindow();
  let turn = 0;
  return (text: string, options: { botId?: string; ownerId?: string; notes?: MemoryRow[] } = {}) => memoryFeedback(window, {
    threadId: "dm", botId: options.botId ?? "reporter", ownerId: options.ownerId ?? "owner",
    runId: String(++turn), createdAt: new Date(2026, 3, 10, 10, turn), sectionId: null, canSave: true, text,
  }, options.notes ?? []);
}

it("isolates pending feedback even if a thread identifier survives a transfer", () => {
  const step = feedback();
  expect(step("Kortare svar").kind).toBe("skip");
  expect(step("Kortare svar", { ownerId: "other" }).kind).toBe("skip");
  expect(step("Kortare svar", { botId: "other" }).kind).toBe("skip");
  expect(step("Gör svaren kortare").kind).toBe("correction");
});

it("a protected style only blocks the corresponding topic, including after Unicode normalization", () => {
  const step = feedback();
  const notes = [{ scope: "section", protected: true, text: "Skriv alltid längre rubriker" } as MemoryRow];
  expect(step("Längre meningar", { notes }).kind).toBe("skip");
  expect(step("Kortare rubriker", { notes }).kind).toBe("skip");
  expect(step("GÖR\u00a0 MENINGARNA LÄNGRE".normalize("NFD"), { notes })).toEqual({
    kind: "correction", text: "Ägaren föredrar längre meningar.",
  });
  expect(step("Korta ner rubrikerna", { notes }).kind).toBe("skip");
});

it.each(["Ångra", "Kom inte ihåg det", "Spara inte det där", "Glöm det", "Minns inte det här",
  "Jag vill inte att du sparar det", "Nej, lagra aldrig detta", "Please don't remember that"])(
  "withdraws pending evidence on %s and requires two fresh runs", text => {
    const step = feedback();
    expect(step("Kortare stycken").kind).toBe("skip");
    expect(step(text).kind).toBe("review");
    expect(step("Korta ner styckena").kind).toBe("skip");
    expect(step("Skriv kortare stycken").kind).toBe("correction");
  },
);

it("the actual queue drops a withdrawn model candidate and a previous signal before learning again", async () => {
  const t = await startHub({ config: { autoMemory: true, autoMemoryDelayMs: 0 } });
  try {
    // Martin may already have the owner-wide "korta svar" rule from memory-recall.
    const owner = await t.login("Kristoffer");
    const bot = await owner.createBot(t, { smartMemory: true });
    const tick = () => t.hub.ctx.autoMemory.tick(new Date(Date.now() + 2000));
    const notes = async () => (await activeNotesForBot(t.hub.ctx.db, owner.user.id, bot.id)).filter(n => n.createdByBotId === bot.id);
    async function send(text: string) {
      t.script.push({ text: "OK." });
      const sent = await owner.send(bot.id, text);
      expect((await owner.waitForRun(sent.runId!)).status).toBe("completed");
      return sent.messageId;
    }
    await send("Kortare svar");
    await tick();
    await send("Jag föredrar korta rubriker");
    await send("Spara inte det där.");
    await send("Skriv kortare svar");
    await tick();
    expect(await notes()).toHaveLength(0);
    const source = await send("Gör svaren kortare");
    await tick();
    expect(await notes()).toMatchObject([{ scope: "bot", sourceMessageId: source, text: "Ägaren föredrar kortare svar." }]);
    expect(t.script.requests).toHaveLength(5);
  } finally {
    await t.close();
  }
});
