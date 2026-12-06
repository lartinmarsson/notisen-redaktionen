import type { AddressInfo } from "node:net";
import type { Bot, RealtimeEvent, Run, User } from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import WebSocket from "ws";
import { buildApp, type Hub } from "../../src/app.js";
import type { Config } from "../../src/config.js";
import type { Clock } from "../../src/lib/clock.js";
import type { ConnectorNet } from "../../src/connectors/net.js";
import { models, providers, users as userTable } from "../../src/db/schema.js";
import { toUser } from "../../src/services/serialize.js";
import { DEMO_MODEL_NAME, seed } from "../../src/db/seed.js";
import type { RegisteredTool } from "../../src/gateway/types.js";
import { updateSettings } from "../../src/services/settings.js";
import { testConfig } from "./env.js";
import { ScriptedProvider } from "./scripted-provider.js";

export interface ApiResponse<T = any> {
  status: number;
  body: T;
}

export class WsClient {
  readonly events: RealtimeEvent[] = [];
  private waiters: { pred: (e: RealtimeEvent) => boolean; resolve: (e: RealtimeEvent) => void }[] = [];

  constructor(readonly socket: WebSocket) {
    socket.on("message", (data) => {
      const event = JSON.parse(String(data)) as RealtimeEvent;
      this.events.push(event);
      this.waiters = this.waiters.filter((w) => {
        if (!w.pred(event)) return true;
        w.resolve(event);
        return false;
      });
    });
  }

  /** Resolves with the first event (already received or future) matching the predicate. */
  waitFor<E extends RealtimeEvent>(pred: (e: RealtimeEvent) => boolean, timeoutMs = 8000): Promise<E> {
    const existing = this.events.find(pred);
    if (existing) return Promise.resolve(existing as E);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for realtime event")), timeoutMs);
      this.waiters.push({
        pred,
        resolve: (e) => {
          clearTimeout(timer);
          resolve(e as E);
        },
      });
    });
  }

  ofType<T extends RealtimeEvent["type"]>(type: T): Extract<RealtimeEvent, { type: T }>[] {
    return this.events.filter((e) => e.type === type) as Extract<RealtimeEvent, { type: T }>[];
  }

  close(): void {
    this.socket.close();
  }
}

export class Client {
  constructor(
    readonly baseUrl: string,
    readonly cookie: string,
    readonly user: User,
  ) {}

  async request<T = any>(method: string, path: string, body?: unknown): Promise<ApiResponse<T>> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        cookie: this.cookie,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  get = <T = any>(path: string) => this.request<T>("GET", path);
  post = <T = any>(path: string, body: unknown = {}) => this.request<T>("POST", path, body);
  patch = <T = any>(path: string, body: unknown) => this.request<T>("PATCH", path, body);
  put = <T = any>(path: string, body: unknown) => this.request<T>("PUT", path, body);
  del = <T = any>(path: string, body?: unknown) => this.request<T>("DELETE", path, body);

  async ws(): Promise<WsClient> {
    const socket = new WebSocket(`${this.baseUrl.replace("http", "ws")}/ws`, { headers: { cookie: this.cookie } });
    const client = new WsClient(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    await client.waitFor((e) => e.type === "hello");
    return client;
  }

  /** Creates a bot on the scripted test model unless another model is given. */
  async createBot(hub: TestHub, overrides: Record<string, unknown> = {}): Promise<Bot> {
    const res = await this.post("/bots", {
      name: `Bot ${Math.random().toString(36).slice(2, 8)}`,
      modelId: hub.scriptedModelId,
      ...overrides,
    });
    if (res.status !== 201) throw new Error(`createBot failed: ${JSON.stringify(res.body)}`);
    return res.body.bot as Bot;
  }

  async send(botId: string, text: string): Promise<{ messageId: string; runId: string | null; steered: boolean }> {
    const res = await this.post(`/bots/${botId}/messages`, { text });
    if (res.status !== 201) throw new Error(`send failed: ${JSON.stringify(res.body)}`);
    return { messageId: res.body.message.id, runId: res.body.runId, steered: res.body.steered };
  }

  /** Polls GET /runs/:id until the run reaches one of the statuses. */
  async waitForRun(runId: string, statuses: Run["status"][] = ["completed", "failed", "stopped"], timeoutMs = 8000): Promise<Run> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const res = await this.get(`/runs/${runId}`);
      if (res.status === 200 && statuses.includes(res.body.run.status)) return res.body.run;
      if (Date.now() > deadline) throw new Error(`Run ${runId} did not reach ${statuses.join("/")}: ${JSON.stringify(res.body)}`);
      await new Promise((r) => setTimeout(r, 40));
    }
  }
}

export interface TestHub {
  hub: Hub;
  baseUrl: string;
  script: ScriptedProvider;
  scriptedModelId: string;
  demoModelId: string;
  users: Record<string, User>;
  login(name: "Martin" | "Fredrik" | "Kristoffer"): Promise<Client>;
  /** Another model answered by the scripted provider (its requests are told apart by `script.models`). */
  scriptedModel(name: `scripted-${string}`, displayName?: string): Promise<string>;
  close(): Promise<void>;
}

export interface StartOptions {
  config?: Partial<Config>;
  extraTools?: RegisteredTool[];
  script?: ScriptedProvider;
  /** Resolver/transport for the connector SSRF rules (simulates public addresses). */
  connectorNet?: Partial<ConnectorNet>;
  /** The scheduler's clock (routines, webhook timestamps). */
  clock?: Clock;
}

export async function startHub(opts: StartOptions = {}): Promise<TestHub> {
  const config = testConfig(opts.config);
  if (opts.connectorNet) config.connectors = { ...config.connectors, net: opts.connectorNet };
  const script = opts.script ?? new ScriptedProvider();
  const hub = await buildApp({
    config,
    extraTools: opts.extraTools,
    clock: opts.clock,
    providerOverride: ({ model }) => (model.name === "scripted" || model.name.startsWith("scripted-") ? script : undefined),
  });
  const { db } = hub.ctx;
  await seed(db, config);
  const [testProvider] = await db
    .insert(providers)
    .values({ name: "Testleverantör", kind: "mock" })
    .onConflictDoUpdate({ target: providers.name, set: { enabled: true } })
    .returning();
  const [scripted] = await db
    .insert(models)
    .values({
      providerId: testProvider!.id,
      name: "scripted",
      displayName: "Skriptad testmodell",
      inputPricePerMTok: 1,
      outputPricePerMTok: 2,
    })
    .onConflictDoUpdate({ target: [models.providerId, models.name], set: { enabled: true } })
    .returning();
  const [demo] = await db.select().from(models).where(eq(models.name, DEMO_MODEL_NAME));
  await updateSettings(db, { emergencyStop: false, botCapPerUser: 1000 });

  await hub.app.listen({ host: "127.0.0.1", port: 0 });
  const baseUrl = `http://127.0.0.1:${(hub.app.server.address() as AddressInfo).port}`;
  // No web proxy in tests: the OAuth provider redirects straight to the hub.
  if (!opts.config?.connectors) {
    config.connectors.oauthRedirectUri = `${baseUrl}/connectors/oauth/callback`;
    config.connectors.returnUrl = "http://app.test/kopplingar";
  }
  // M7: Google mode has no dev routes; its tests sign in through the fake OpenID provider.
  const devUsers =
    config.authMode === "dev"
      ? ((await (await fetch(`${baseUrl}/auth/dev-users`)).json()) as { users: User[] })
      : { users: (await db.select().from(userTable)).map(toUser) };
  const users = Object.fromEntries(devUsers.users.map((u) => [u.name, u]));

  return {
    hub,
    baseUrl,
    script,
    scriptedModelId: scripted!.id,
    // Google mode seeds no demo model.
    demoModelId: demo?.id ?? "",
    users,
    async login(name) {
      const user = users[name]!;
      const res = await fetch(`${baseUrl}/auth/dev-login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: user.id }),
      });
      const setCookie = res.headers.get("set-cookie") ?? "";
      return new Client(baseUrl, setCookie.split(";")[0]!, user);
    },
    async scriptedModel(name, displayName) {
      const [row] = await db
        .insert(models)
        .values({ providerId: testProvider!.id, name, displayName: displayName ?? name, inputPricePerMTok: 1, outputPricePerMTok: 2 })
        .onConflictDoUpdate({ target: [models.providerId, models.name], set: { enabled: true } })
        .returning();
      return row!.id;
    },
    async close() {
      await hub.app.close();
    },
  };
}
