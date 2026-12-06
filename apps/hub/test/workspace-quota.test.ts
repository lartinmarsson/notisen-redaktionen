import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Bot, ToolCall } from "@redaktionen/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { workspaceUsage } from "../src/files/quota.js";
import { workspaceRoot } from "../src/gateway/tools/workspace.js";
import { testConfig } from "./support/env.js";
import { type Client, startHub, type TestHub } from "./support/harness.js";

/** The total workspace limit (M5 step C), here 1000 bytes so the tests stay small. */
const LIMIT = 1000;

let t: TestHub;
let martin: Client;
let root: string;

beforeAll(async () => {
  const base = testConfig();
  t = await startHub({ config: { workspace: { ...base.workspace, maxTotalBytes: LIMIT } } });
  martin = await t.login("Martin");
  root = workspaceRoot(t.hub.ctx.config.dataDir, t.users.Martin!.id);
});
afterAll(() => t.close());
beforeEach(async () => {
  t.script.reset();
  await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
});

async function put(p: string, bytes: number): Promise<{ status: number; body: any }> {
  const res = await fetch(`${t.baseUrl}/workspace/file?path=${encodeURIComponent(p)}`, {
    method: "PUT",
    headers: { cookie: martin.cookie, "content-type": "application/octet-stream" },
    body: Buffer.alloc(bytes, 97),
  });
  return { status: res.status, body: await res.json() };
}

async function oneCall(bot: Bot, turn: { toolCalls: { name: string; args: Record<string, unknown> }[] }): Promise<ToolCall> {
  t.script.push(turn, { text: "Klart." });
  const runId = (await martin.send(bot.id, "Gör det")).runId!;
  await martin.waitForRun(runId, ["completed", "failed", "stopped"], 20_000);
  return (await martin.get(`/runs/${runId}`)).body.toolCalls[0];
}

describe("the workspace's total limit (M5 step C)", () => {
  it("uploads: 413 workspace_full with a Swedish message; overwriting counts only the growth", async () => {
    expect((await put("a.txt", 600)).status).toBe(201);
    const full = await put("b.txt", 600);
    expect(full.status).toBe(413);
    expect(full.body.error.code).toBe("workspace_full");
    expect(full.body.error.message).toMatch(/^Arbetsytan är full: 600 byte av 1000 byte används och 600 byte till får inte plats\./);
    expect(full.body.error.message).toContain("alla dina bots");
    expect(await readdir(root)).toEqual(["a.txt"]);
    // Replacing a.txt with a bigger file fits: only the difference counts.
    expect((await put("a.txt", 950)).status).toBe(201);
    expect(await workspaceUsage(t.hub.ctx.config.dataDir, t.users.Martin!.id)).toBe(950);
    expect((await put("mapp/c.txt", 50)).status).toBe(201);
    expect((await put("mapp/d.txt", 1)).status).toBe(413);
  });

  it("write_file and run_code refuse what does not fit, also when the code catches the error", async () => {
    const bot = await martin.createBot(t, { selfCheck: "off" });
    await writeFile(path.join(root, "stor.txt"), Buffer.alloc(900, 97));

    const w = await oneCall(bot, { toolCalls: [{ name: "write_file", args: { path: "ny.txt", content: "x".repeat(200) } }] });
    expect(w).toMatchObject({ tool: "write_file", errorCode: "workspace_full" });
    expect(w.error).toMatch(/Arbetsytan är full: 900 byte av 1000 byte används och 200 byte till får inte plats/);
    const small = await oneCall(bot, { toolCalls: [{ name: "write_file", args: { path: "liten.txt", content: "x".repeat(50) } }] });
    expect(small.errorCode).toBeNull();

    const caught = await oneCall(bot, {
      toolCalls: [
        {
          name: "run_code",
          args: {
            code: "files.write('ok.txt', 'x'.repeat(20));\ntry { files.write('kod.txt', 'y'.repeat(100)); } catch (e) { console.log('fångat'); }\n1",
          },
        },
      ],
    });
    expect(caught).toMatchObject({ tool: "run_code", errorCode: "workspace_full" });
    expect(caught.error).toMatch(/Arbetsytan är full/);
    expect(caught.error).toContain("Skrivna filer: /workspace/ok.txt");
    expect((await readdir(root)).sort()).toEqual(["liten.txt", "ok.txt", "stor.txt"]);
  });

  it("a hand-over's files must fit in the recipient's workspace", async () => {
    const a = await martin.createBot(t, { selfCheck: "off", name: `Avsändare-${Math.random().toString(36).slice(2, 6)}` });
    const b = await martin.createBot(t, { selfCheck: "off", name: `Mottagare-${Math.random().toString(36).slice(2, 6)}` });
    await writeFile(path.join(root, "underlag.txt"), Buffer.alloc(600, 97));
    const call = await oneCall(a, { toolCalls: [{ name: "hand_off", args: { recipient: b.name, summary: "Ta över", files: ["underlag.txt"] } }] });
    expect(call).toMatchObject({ tool: "hand_off", outcome: "refused", errorCode: "workspace_full", exchangeId: null });
    expect(call.error).toMatch(
      /Mottagarens arbetsyta har inte plats för filerna \(600 byte; 600 byte av 1000 byte används\)\. Inget lämnades över\./,
    );
    expect(await readdir(root)).toEqual(["underlag.txt"]);
  });
});
