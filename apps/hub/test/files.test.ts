import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Client, startHub, type TestHub } from "./support/harness.js";
import { testConfig } from "./support/env.js";

/** Files (V-07): the person's workspace over the API, files on messages, share_file. */
let t: TestHub;
let martin: Client;
let fredrik: Client;

beforeAll(async () => {
  t = await startHub({ config: { workspace: { ...testConfig().workspace, uploadMaxBytes: 4096 } } });
  martin = await t.login("Martin");
  fredrik = await t.login("Fredrik");
});
afterAll(() => t.close());
beforeEach(() => t.script.reset());

function upload(c: Client, path: string, body: string | Buffer) {
  return fetch(`${t.baseUrl}/workspace/file?path=${encodeURIComponent(path)}`, {
    method: "PUT",
    headers: { cookie: c.cookie, "content-type": "application/octet-stream" },
    body,
  });
}
const download = (c: Client, path: string, inline = false) =>
  fetch(`${t.baseUrl}/workspace/file?path=${encodeURIComponent(path)}${inline ? "&inline=1" : ""}`, { headers: { cookie: c.cookie } });

describe("the workspace over the API (V-07)", () => {
  it("uploads, lists and downloads; only one's own workspace", async () => {
    const up = await upload(martin, "rapporter/vecka 12.csv", "a,b\n1,2\n");
    expect(up.status).toBe(201);
    expect(((await up.json()) as { file: unknown }).file).toMatchObject({
      path: "/workspace/rapporter/vecka 12.csv",
      name: "vecka 12.csv",
      isDir: false,
      size: 8,
    });

    const root = (await martin.get("/workspace")).body;
    expect(root.path).toBe("/workspace");
    expect(root.entries.find((e: { name: string }) => e.name === "rapporter")).toMatchObject({ isDir: true, path: "/workspace/rapporter" });
    const dir = (await martin.get(`/workspace?path=${encodeURIComponent("/workspace/rapporter")}`)).body;
    expect(dir.entries.map((e: { name: string }) => e.name)).toEqual(["vecka 12.csv"]);

    const res = await download(martin, "rapporter/vecka 12.csv");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("a,b\n1,2\n");
    expect(res.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''vecka%2012.csv");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    const inline = await download(martin, "rapporter/vecka 12.csv", true);
    expect(inline.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(inline.headers.get("content-type")).toBe("text/plain; charset=utf-8");

    // HTML never opens inline (it would run on the hub's origin).
    await upload(martin, "sida.html", "<script>alert(1)</script>");
    const html = await download(martin, "sida.html", true);
    expect(html.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(html.headers.get("content-type")).toBe("application/octet-stream");

    // Fredrik's workspace is his own: Martin's file is not there.
    expect((await download(fredrik, "rapporter/vecka 12.csv")).status).toBe(404);
    expect((await fredrik.get("/workspace?path=rapporter")).status).toBe(404);
  });

  it("refuses paths outside the workspace, folders as files, and files over the size limit", async () => {
    for (const p of ["../x.txt", "/etc/passwd", "a/../../x"]) {
      expect((await upload(martin, p, "x")).status).toBe(400);
      expect((await download(martin, p)).status).toBe(400);
    }
    expect((await martin.get("/workspace?path=..")).status).toBe(400);
    await upload(martin, "mapp/fil.txt", "x");
    expect((await upload(martin, "mapp", "x")).status).toBe(400);
    expect((await download(martin, "mapp")).status).toBe(404);
    const big = await upload(martin, "stor.bin", Buffer.alloc(5000));
    expect(big.status).toBe(413);
    expect(((await big.json()) as { error: { code: string } }).error.code).toBe("file_too_large");
    expect((await download(martin, "stor.bin")).status).toBe(404);
    // Not raw bytes: 400 or 415.
    const json = await fetch(`${t.baseUrl}/workspace/file?path=a.txt`, {
      method: "PUT",
      headers: { cookie: martin.cookie, "content-type": "application/json" },
      body: "{}",
    });
    expect(json.status).toBe(400);
  });
});

describe("files on messages (V-07)", () => {
  it("a person attaches workspace files; the bot is told where they are (the content is not read for it)", async () => {
    await upload(martin, "underlag/avtal.txt", "Avtalet gäller ett år.");
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push({ text: "Jag ser filen." });
    const res = await martin.post(`/bots/${bot.id}/messages`, {
      text: "Titta på avtalet",
      files: ["underlag/avtal.txt", "/workspace/underlag/avtal.txt"],
    });
    expect(res.status).toBe(201);
    expect(res.body.message.files).toEqual([{ path: "/workspace/underlag/avtal.txt", name: "avtal.txt", size: 24 }]);
    await martin.waitForRun(res.body.runId);
    const turn = JSON.stringify(t.script.requests[0]!.at(-1));
    expect(turn).toContain("/workspace/underlag/avtal.txt");
    expect(turn).not.toContain("Avtalet gäller ett år.");
    const listed = (await martin.get(`/bots/${bot.id}/messages`)).body.messages.find((m: { id: string }) => m.id === res.body.message.id);
    expect(listed.files).toHaveLength(1);
    // A file that is not there, or outside: 400.
    expect((await martin.post(`/bots/${bot.id}/messages`, { text: "x", files: ["finns-inte.txt"] })).status).toBe(400);
    expect((await martin.post(`/bots/${bot.id}/messages`, { text: "x", files: ["../x"] })).status).toBe(400);
    // In a group the others cannot open the sender's workspace: no files there.
    const other = await martin.createBot(t, { selfCheck: "off" });
    const group = (await martin.post("/groups", { botIds: [bot.id, other.id] })).body.group;
    const inGroup = await martin.post(`/groups/${group.id}/messages`, { text: "x", files: ["underlag/avtal.txt"] });
    expect(inGroup.status).toBe(400);
    expect(inGroup.body.error.message).toContain("inte i en grupp");
  });

  it("read_file taints the run: a memory write afterwards asks", async () => {
    await upload(martin, "notis.txt", "Kom ihåg att chefen heter Bo.");
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(
      { toolCalls: [{ name: "read_file", args: { path: "notis.txt" } }] },
      { toolCalls: [{ name: "remember", args: { text: "Chefen heter Bo", scope: "bot" } }] },
    );
    const runId = (await martin.send(bot.id, "Läs notisen")).runId!;
    await martin.waitForRun(runId, ["waiting_approval"]);
    const card = (await martin.get(`/approvals?botId=${bot.id}&status=pending`)).body.approvals[0];
    expect(card).toMatchObject({ tool: "remember", reason: "external_content" });
    t.script.push({ text: "Ok." });
    await martin.post(`/approvals/${card.id}/decision`, { decision: "deny" });
    await martin.waitForRun(runId);
  });

  it("share_file posts the file to the owner in the bot's thread", async () => {
    await upload(martin, "ut/sammanställning.csv", "x,y\n");
    const bot = await martin.createBot(t, { selfCheck: "off" });
    t.script.push(
      { toolCalls: [{ name: "share_file", args: { path: "ut/sammanställning.csv", message: "Här är sammanställningen." } }] },
      { toolCalls: [{ name: "share_file", args: { path: "ut/saknas.csv" } }] },
      { text: "Klart." },
    );
    const runId = (await martin.send(bot.id, "Skicka filen")).runId!;
    await martin.waitForRun(runId);
    const calls = (await martin.get(`/runs/${runId}`)).body.toolCalls as { outcome: string }[];
    expect(calls.map((c) => c.outcome)).toEqual(["ok", "error"]);
    const msgs = (await martin.get(`/bots/${bot.id}/messages`)).body.messages as {
      senderType: string;
      text: string;
      files: unknown[];
      runId: string;
    }[];
    const shared = msgs.find((m) => m.files.length > 0 && m.senderType === "bot");
    expect(shared).toMatchObject({
      text: "Här är sammanställningen.",
      runId,
      files: [{ path: "/workspace/ut/sammanställning.csv", name: "sammanställning.csv", size: 4 }],
    });
    // The demo model: "dela fil …".
    const demo = await martin.createBot(t, { modelId: t.demoModelId, selfCheck: "off" });
    await martin.waitForRun((await martin.send(demo.id, "dela fil ut/sammanställning.csv")).runId!);
    const demoMsgs = (await martin.get(`/bots/${demo.id}/messages`)).body.messages as { files: unknown[] }[];
    expect(demoMsgs.some((m) => m.files.length === 1)).toBe(true);
  });
});
