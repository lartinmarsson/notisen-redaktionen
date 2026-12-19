import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { imageSlug } from "../src/gateway/tools/create-image.js";
import { imageTypeOf } from "../src/providers/openai-compatible.js";
import { guessPurpose } from "../src/services/providers.js";
import { startFakeOpenAI, TINY_PNG_B64 } from "./support/fake-openai.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** Image models and create_image: an admin chooses the image model; the bot's picture lands in the workspace and the thread. */
let t: TestHub;
let fake: Awaited<ReturnType<typeof startFakeOpenAI>>;
let martin: Client;
let fredrik: Client;
let providerId: string;
const ids: Record<string, string> = {};

type ToolRow = { name: string; offered: boolean; unavailableReason: string | null };
const toolOf = async (botId: string) =>
  ((await martin.get(`/bots/${botId}/tools`)).body.tools as ToolRow[]).find((x) => x.name === "create_image")!;

/** How many pictures the workspace holds (the folder is made by the first picture). */
const pictures = async () => (((await martin.get("/workspace?path=bilder")).body?.entries as unknown[] | undefined) ?? []).length;

beforeAll(async () => {
  t = await startHub();
  fake = await startFakeOpenAI();
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
  const p = await martin.post("/admin/providers", { name: "Bildfejk", baseUrl: fake.baseUrl, apiKey: "good-key" });
  expect(p.status).toBe(201);
  providerId = p.body.provider.id;
  for (const name of ["gpt-image-test", "fake-image-url", "fake-image-text", "fake-image-refused", "fake-image-limit", "fake-plain"]) {
    const m = await martin.post("/admin/models", { providerId, name });
    expect(m.status).toBe(201);
    ids[name] = m.body.model.id;
  }
});
afterAll(async () => {
  // Settings and providers are shared by every test file: leave none behind.
  await martin.patch("/admin/settings", { imageModelId: null });
  await martin.del(`/admin/providers/${providerId}`);
  await fake.close();
  await t.close();
});
beforeEach(() => t.script.reset());

describe("image models", () => {
  it("the purpose is guessed from the name, and an admin can change it", async () => {
    expect(guessPurpose("gpt-image-2.6")).toBe("image");
    expect(guessPurpose("openai/dall-e-3")).toBe("image");
    expect(guessPurpose("imagen-4.0-generate")).toBe("image");
    expect(guessPurpose("gpt-6.2-sol")).toBe("chat");
    expect(guessPurpose("imaginary-chat")).toBe("chat");

    const all = (await martin.get("/admin/models")).body.models as { id: string; purpose: string }[];
    expect(all.find((m) => m.id === ids["gpt-image-test"])!.purpose).toBe("image");
    expect(all.find((m) => m.id === ids["fake-plain"])!.purpose).toBe("chat");

    const toImage = await martin.patch(`/admin/models/${ids["fake-plain"]}`, { purpose: "image" });
    expect(toImage.body.model.purpose).toBe("image");
    expect((await martin.patch(`/admin/models/${ids["fake-plain"]}`, { purpose: "chat" })).body.model.purpose).toBe("chat");
  });

  it("an image model is never offered as, or accepted as, a bot's model", async () => {
    const offered = (await fredrik.get("/models")).body.models as { id: string }[];
    expect(offered.some((m) => m.id === ids["gpt-image-test"])).toBe(false);
    expect(offered.some((m) => m.id === ids["fake-plain"])).toBe(true);

    const bot = await martin.createBot(t, { selfCheck: "off" });
    const res = await martin.patch(`/bots/${bot.id}`, { modelId: ids["gpt-image-test"] });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("bildmodell");
    expect((await martin.patch("/admin/settings", { defaultModelId: ids["gpt-image-test"] })).status).toBe(400);
  });

  it("the image model must be an image model, and only an admin chooses it", async () => {
    expect((await fredrik.patch("/admin/settings", { imageModelId: ids["gpt-image-test"] })).status).toBe(403);
    const chat = await martin.patch("/admin/settings", { imageModelId: ids["fake-plain"] });
    expect(chat.status).toBe(400);
    expect(chat.body.error.message).toBe("Modellen är ingen bildmodell.");
    expect((await martin.get("/admin/settings")).body.settings.imageModelId).toBeNull();
  });
});

describe("create_image", () => {
  it("is not offered while no image model is chosen, and the tool list says why", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ text: "Hej." });
    await martin.waitForRun((await martin.send(bot.id, "Hej")).runId!);
    expect(t.script.offeredSpecs[0]!.map((s) => s.name)).not.toContain("create_image");
    const tool = await toolOf(bot.id);
    expect(tool.offered).toBe(false);
    expect(tool.unavailableReason).toContain("Ingen bildmodell är vald");

    // Called anyway: an error back to the model, nothing saved.
    t.script.reset();
    t.script.push({ toolCalls: [{ name: "create_image", args: { prompt: "En räv" } }] }, { text: "Går inte." });
    const runId = (await martin.send(bot.id, "Rita")).runId!;
    await martin.waitForRun(runId);
    const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls as { outcome: string; error: string | null }[];
    expect(calls[0]!.outcome).toBe("error");
    expect(calls[0]!.error).toContain("Ingen bildmodell är vald");
  });

  it("makes the picture, saves it in the workspace and shows it in the bot's thread", async () => {
    const set = await martin.patch("/admin/settings", { imageModelId: ids["gpt-image-test"] });
    expect(set.status).toBe(200);
    expect(set.body.settings.imageModelId).toBe(ids["gpt-image-test"]);

    const bot = await martin.createBot(t, { selfCheck: "off" });
    const tool = await toolOf(bot.id);
    expect(tool).toMatchObject({ offered: true, unavailableReason: null });

    t.script.push({ toolCalls: [{ name: "create_image", args: { prompt: "En röd räv i snö, akvarell", format: "landscape" } }] }, { text: "Klart." });
    const runId = (await martin.send(bot.id, "Rita en räv")).runId!;
    await martin.waitForRun(runId);
    expect(t.script.offeredSpecs[0]!.map((s) => s.name)).toContain("create_image");

    const sent = fake.requests.at(-1)!.body;
    expect(sent).toEqual({ model: "gpt-image-test", prompt: "En röd räv i snö, akvarell", n: 1, size: "1536x1024" });

    const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls as { outcome: string; error: string | null }[];
    expect(calls.map((c) => c.outcome)).toEqual(["ok"]);
    // The model gets the path, never the picture.
    const back = JSON.stringify(t.script.requests[1]!.at(-1));
    expect(back).toMatch(/\/workspace\/bilder\/\d{4}-\d{2}-\d{2}-en-rod-rav-i-sno-akvarell-[0-9a-f]{4}\.png/);
    expect(back).not.toContain(TINY_PNG_B64.slice(0, 20));

    const msgs = (await martin.get(`/bots/${bot.id}/messages`)).body.messages as {
      senderType: string;
      runId: string;
      files: { path: string; name: string; size: number }[];
    }[];
    const shown = msgs.find((m) => m.senderType === "bot" && m.files.length > 0)!;
    expect(shown.runId).toBe(runId);
    const png = Buffer.from(TINY_PNG_B64, "base64");
    expect(shown.files).toHaveLength(1);
    expect(shown.files[0]!.size).toBe(png.length);
    expect(shown.files[0]!.path).toMatch(/^\/workspace\/bilder\/.+\.png$/);

    const file = await fetch(`${t.baseUrl}/workspace/file?path=${encodeURIComponent(shown.files[0]!.path)}&inline=1`, {
      headers: { cookie: martin.cookie },
    });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await file.arrayBuffer()).equals(png)).toBe(true);
    // Another person cannot open it.
    const other = await fetch(`${t.baseUrl}/workspace/file?path=${encodeURIComponent(shown.files[0]!.path)}`, {
      headers: { cookie: fredrik.cookie },
    });
    expect(other.status).toBe(404);
  });

  it("a refusal, an address instead of a picture, or something that is no picture: an error, nothing saved", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const before = await pictures();
    for (const [model, expected] of [
      ["fake-image-refused", "rejected by the safety system"],
      ["fake-image-url", "ingen bild i svaret"],
      ["fake-image-text", "ingen bild (PNG, JPEG eller WebP)"],
    ] as const) {
      expect((await martin.patch("/admin/settings", { imageModelId: ids[model] })).status).toBe(200);
      t.script.reset();
      t.script.push({ toolCalls: [{ name: "create_image", args: { prompt: "En räv" } }] }, { text: "Gick inte." });
      const runId = (await martin.send(bot.id, "Rita")).runId!;
      await martin.waitForRun(runId);
      const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls as { outcome: string; error: string | null }[];
      expect(calls[0]!.outcome).toBe("error");
      expect(calls[0]!.error).toContain(expected);
      // Models other than gpt-image are asked to send the picture in the answer.
      expect(fake.requests.at(-1)!.body).toEqual({ model, prompt: "En räv", n: 1, response_format: "b64_json" });
    }
    expect(await pictures()).toBe(before);
    const msgs = (await martin.get(`/bots/${bot.id}/messages`)).body.messages as { files: unknown[] }[];
    expect(msgs.every((m) => m.files.length === 0)).toBe(true);
  });

  it("honours the image provider's Retry-After across runs and allows new probes after expiry", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    const attempts = () => fake.requests.filter(r => r.body.model === "fake-image-limit").length;
    const at = Date.now();
    const clock = vi.spyOn(t.hub.ctx.clock, "now").mockReturnValue(new Date(at));
    const invoke = async () => {
      t.script.push({ toolCalls: [{ name: "create_image", args: { prompt: "En räv i snön" } }] }, { text: "Väntar." });
      const id = (await martin.send(bot.id, "Rita en räv")).runId!;
      await martin.waitForRun(id);
      return (await martin.get(`/runs/${id}`)).body.toolCalls[0];
    };
    try {
      await martin.patch("/admin/settings", { imageModelId: ids["fake-image-limit"] });
      const first = await invoke();
      expect(first.error).toContain("HTTP 429");
      expect(first.error).not.toContain("provider detail");
      clock.mockReturnValue(new Date(at + 119_999));
      expect((await invoke()).error).toBe(first.error);
      expect(attempts()).toBe(1);
      clock.mockReturnValue(new Date(at + 120_001));
      expect((await invoke()).error).toContain("HTTP 429");
      expect(attempts()).toBe(2);
      await martin.patch("/admin/settings", { imageModelId: ids["gpt-image-test"] });
      expect((await invoke()).outcome).toBe("ok");
    } finally { clock.mockRestore(); }
  });

  it("a chosen image model that is turned off: the tool says so", async () => {
    await martin.patch("/admin/settings", { imageModelId: ids["gpt-image-test"] });
    await martin.patch(`/admin/models/${ids["gpt-image-test"]}`, { enabled: false });
    try {
      const bot = await martin.createBot(t, { selfCheck: "off" });
      t.script.push({ toolCalls: [{ name: "create_image", args: { prompt: "En räv" } }] }, { text: "Gick inte." });
      const runId = (await martin.send(bot.id, "Rita")).runId!;
      await martin.waitForRun(runId);
      const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls as { outcome: string; error: string | null }[];
      expect(calls[0]!.error).toContain("avstängd eller borttagen");
    } finally {
      await martin.patch(`/admin/models/${ids["gpt-image-test"]}`, { enabled: true });
    }
  });
});

describe("helpers", () => {
  it("imageSlug makes a file name out of a description", () => {
    expect(imageSlug("En röd räv i snö, akvarell")).toBe("en-rod-rav-i-sno-akvarell");
    expect(imageSlug("../../etc/passwd")).toBe("etc-passwd");
    expect(imageSlug("!!!")).toBe("bild");
    expect(imageSlug("a".repeat(100)).length).toBe(40);
  });

  it("imageTypeOf reads the type from the first bytes", () => {
    expect(imageTypeOf(Buffer.from(TINY_PNG_B64, "base64"))).toEqual({ mime: "image/png", ext: "png" });
    expect(imageTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toEqual({ mime: "image/jpeg", ext: "jpg" });
    expect(imageTypeOf(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toEqual({ mime: "image/webp", ext: "webp" });
    expect(imageTypeOf(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
  });
});
