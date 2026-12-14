import { BotSchema, BotSectionSchema, type BotSection } from "@redaktionen/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Sections: a person's own headings for sorting their bots in the sidebar. */

let t: TestHub;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(async () => {
  await t.close();
});

const sections = async (c: Client) => (await c.get("/bot-sections")).body.sections as BotSection[];
async function create(c: Client, name: string): Promise<BotSection> {
  const res = await c.post("/bot-sections", { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return BotSectionSchema.parse(res.body.section);
}
const sectionOf = async (c: Client, botId: string) => BotSchema.parse((await c.get(`/bots/${botId}`)).body.bot).sectionId;

describe("sections", () => {
  it("are created in order, renamed and reordered; a name can be used once per person, whatever its case", async () => {
    const a = await create(martin, "  Redaktionen ");
    const b = await create(martin, "Finans");
    const c = await create(martin, "IT");
    expect(a.name).toBe("Redaktionen");
    expect((await sections(martin)).map((s) => s.name)).toEqual(["Redaktionen", "Finans", "IT"]);

    expect((await martin.post("/bot-sections", { name: "redaktionen" })).status).toBe(409);
    expect((await martin.post("/bot-sections", { name: "   " })).status).toBe(400);
    expect((await martin.patch(`/bot-sections/${b.id}`, { name: "IT" })).status).toBe(409);
    // The same name is free for someone else.
    await create(fredrik, "Redaktionen");

    const renamed = await martin.patch(`/bot-sections/${b.id}`, { name: "Ekonomi" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.section.name).toBe("Ekonomi");

    const ordered = await martin.put("/bot-sections/order", { ids: [c.id, a.id, b.id] });
    expect(ordered.status).toBe(200);
    expect((ordered.body.sections as BotSection[]).map((s) => s.name)).toEqual(["IT", "Redaktionen", "Ekonomi"]);
    expect((await sections(martin)).map((s) => s.name)).toEqual(["IT", "Redaktionen", "Ekonomi"]);
    // The order must be all of the person's sections, each once.
    expect((await martin.put("/bot-sections/order", { ids: [c.id, a.id] })).status).toBe(400);
    expect((await martin.put("/bot-sections/order", { ids: [c.id, a.id, a.id] })).status).toBe(400);
  });

  it("a bot is put in one of its owner's sections and taken out again; deleting the section leaves the bot", async () => {
    const section = await create(martin, "Sport");
    const bot = await martin.createBot(t);
    expect(await sectionOf(martin, bot.id)).toBeNull();

    const moved = await martin.patch(`/bots/${bot.id}`, { sectionId: section.id });
    expect(moved.status).toBe(200);
    expect(moved.body.bot.sectionId).toBe(section.id);
    expect(((await martin.get("/bots")).body.bots as { id: string; sectionId: string | null }[]).find((b) => b.id === bot.id)!.sectionId).toBe(section.id);

    expect((await martin.patch(`/bots/${bot.id}`, { sectionId: null })).body.bot.sectionId).toBeNull();
    await martin.patch(`/bots/${bot.id}`, { sectionId: section.id });

    expect((await martin.del(`/bot-sections/${section.id}`)).status).toBe(200);
    expect((await sections(martin)).some((s) => s.id === section.id)).toBe(false);
    expect(await sectionOf(martin, bot.id)).toBeNull();
    // The bot itself is untouched.
    expect((await martin.get(`/bots/${bot.id}`)).body.bot.name).toBe(bot.name);
  });

  it("are the person's own: nobody else can see, change, delete or use them", async () => {
    const mine = await create(martin, "Bara min");
    expect((await sections(fredrik)).some((s) => s.id === mine.id)).toBe(false);
    expect((await fredrik.patch(`/bot-sections/${mine.id}`, { name: "Kapad" })).status).toBe(404);
    expect((await fredrik.del(`/bot-sections/${mine.id}`)).status).toBe(404);
    const theirs = await fredrik.createBot(t);
    expect((await fredrik.patch(`/bots/${theirs.id}`, { sectionId: mine.id })).status).toBe(404);
    expect(await sectionOf(fredrik, theirs.id)).toBeNull();
    expect((await sections(martin)).find((s) => s.id === mine.id)!.name).toBe("Bara min");
  });
});
