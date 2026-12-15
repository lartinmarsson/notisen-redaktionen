import type { Model, SyncModelsResponse } from "@redaktionen/shared";
import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { type Client, startHub, type TestHub } from "./support/harness.js";

const proxy = Fastify();
const key = "test-claude-catalog-key";
const sonnet = "claude-sonnet-4-5";
const haiku = "claude-haiku-4-5";
const headers: (string | undefined)[] = [];
let catalog: string[] | null;
let t: TestHub;
let admin: Client;
let providerId: string;
let otherId: string;
const path = (id: string) => `/admin/providers/${id}/sync-models`;
const scoped = (id: string) => path(id) + "?family=claude";

beforeAll(async () => {
  proxy.get("/v1/models", async (req, reply) => {
    headers.push(req.headers.authorization);
    if (!catalog) return reply.code(401).send({ error: { message: "Rejected " + req.headers.authorization } });
    return { data: catalog.map(id => ({ id })) };
  });
  const baseUrl = (await proxy.listen({ host: "127.0.0.1", port: 0 })) + "/v1";
  t = await startHub();
  admin = await t.login("Martin");
  const add = async (name: string) => {
    const res = await admin.post("/admin/providers", { name, baseUrl, apiKey: key });
    expect(res.status).toBe(201);
    return res.body.provider.id as string;
  };
  providerId = await add("CLIProxy");
  otherId = await add("Annan modellkälla");
});
beforeEach(() => {
  headers.length = 0;
  catalog = [];
});
afterAll(async () => {
  for (const id of [providerId, otherId]) if (id) await admin.del("/admin/providers/" + id);
  await t?.close();
  await proxy.close();
});

it("imports only missing Claude chat models and preserves disabled models, prices and display names", async () => {
  const existing = { providerId, name: haiku, displayName: "Eget namn", enabled: false, inputPricePerMTok: 5 };
  expect((await admin.post("/admin/models", existing)).status).toBe(201);
  catalog = ["gpt-5", haiku, sonnet, sonnet, "gpt-image-1"];
  const first = await admin.post<SyncModelsResponse>(scoped(providerId));
  expect(first.status).toBe(200);
  expect(headers).toEqual(["Bearer " + key]);
  expect(first.body).toMatchObject({ added: 1, existing: 1 });
  expect(first.body.models).toHaveLength(2);
  expect(first.body.models.find(m => m.name === haiku)).toMatchObject(existing);
  expect(first.body.models.find(m => m.name === sonnet)).toMatchObject({ providerId, enabled: true, purpose: "chat" });
  const all = await admin.get<{ models: Model[] }>("/admin/models");
  expect(all.body.models.filter(m => m.providerId === providerId)).toHaveLength(2);
  expect((await admin.post(scoped(providerId))).body).toMatchObject({ added: 0, existing: 2 });
  // The unfiltered action still includes GPT and image models.
  const full = await admin.post(path(providerId));
  expect(full.body).toMatchObject({ added: 2, existing: 2 });
  expect(full.body.models).toHaveLength(4);
});

it("reports an empty filtered list and never echoes provider error bodies or credentials", async () => {
  catalog = ["gpt-5"];
  expect((await admin.post(scoped(providerId))).body).toEqual({ added: 0, existing: 0, models: [] });
  catalog = null;
  const denied = await admin.post(scoped(providerId));
  expect(denied.status).toBe(502);
  expect(denied.body.error.message).toMatch(/API-nyckel/);
  expect(JSON.stringify(denied.body)).not.toContain(key);
});

it("refuses invalid scopes, non-admins, other providers and disabled CLIProxy before any network call", async () => {
  const member = await t.login("Fredrik");
  expect((await member.post(scoped(providerId))).status).toBe(403);
  expect((await admin.post(path(providerId) + "?family=cluade")).status).toBe(400);
  expect((await admin.post(scoped(otherId))).status).toBe(400);
  await admin.patch("/admin/providers/" + providerId, { enabled: false });
  try {
    expect((await admin.post(scoped(providerId))).status).toBe(400);
    expect(headers).toEqual([]);
  } finally {
    await admin.patch("/admin/providers/" + providerId, { enabled: true });
  }
});
