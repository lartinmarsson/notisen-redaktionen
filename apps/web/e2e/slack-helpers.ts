import { type APIRequestContext, expect } from "@playwright/test";
import { FAKE_SLACK_URL } from "./env";

/**
 * The Slack tests (milestone 6 step B) drive the hub's fake Slack, started by e2e/start-hub.sh on
 * :4110: they create a Slack app, people and channels there, post as people and press buttons. The
 * app itself is only used through its UI (and the hub's API for setup).
 */
export const FAKE_SLACK = FAKE_SLACK_URL;

export type FakeApp = { appId: string; appToken: string; botToken: string; botUserId: string; botId: string };
export type FakeMessage = { channel: string; ts: string; thread_ts?: string; user: string; bot_id?: string; text: string; blocks?: unknown[]; edited?: boolean };

async function fakePost<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const res = await request.post(`${FAKE_SLACK}${path}`, { data });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as T;
}

export function fakeApp(request: APIRequestContext, name: string, scopes?: string[]): Promise<FakeApp> {
  return fakePost<FakeApp>(request, "/_fake/apps", { name, ...(scopes ? { scopes } : {}) });
}

export async function fakeRevoke(request: APIRequestContext, appId: string): Promise<void> {
  await fakePost(request, "/_fake/apps/revoke", { appId });
}

export async function fakeUser(request: APIRequestContext, name: string, email?: string): Promise<string> {
  return (await fakePost<{ id: string }>(request, "/_fake/users", { name, ...(email ? { email } : {}) })).id;
}

export async function fakeChannel(request: APIRequestContext, name: string, members: string[]): Promise<string> {
  return (await fakePost<{ id: string }>(request, "/_fake/channels", { name, members })).id;
}

export async function fakeDm(request: APIRequestContext, userId: string, appId: string): Promise<string> {
  return (await fakePost<{ channel: string }>(request, "/_fake/dm", { userId, appId })).channel;
}

/** A message posted in Slack by a person; `<@U…>` in the text is a mention. */
export async function fakePostMessage(request: APIRequestContext, user: string, channel: string, text: string, threadTs?: string): Promise<string> {
  return (await fakePost<{ ts: string }>(request, "/_fake/messages", { user, channel, text, ...(threadTs ? { threadTs } : {}) })).ts;
}

export async function fakeMessages(request: APIRequestContext, q: { channel?: string; threadTs?: string; user?: string }): Promise<FakeMessage[]> {
  const params = new URLSearchParams(Object.entries(q).filter((e): e is [string, string] => !!e[1]));
  const res = await request.get(`${FAKE_SLACK}/_fake/messages?${params.toString()}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { messages: FakeMessage[] }).messages;
}

/** Waits for a message by `user` (in a thread or channel) whose text or blocks contain `text`; returns it. */
export async function waitForSlackMessage(
  request: APIRequestContext,
  q: { channel: string; threadTs?: string; user: string },
  text: string | RegExp,
  timeout = 30_000,
): Promise<FakeMessage> {
  let found: FakeMessage | undefined;
  await expect
    .poll(
      async () => {
        const list = await fakeMessages(request, q);
        const all = (m: FakeMessage) => `${m.text}\n${JSON.stringify(m.blocks ?? [])}`;
        found = list.find((m) => (typeof text === "string" ? all(m).includes(text) : text.test(all(m))));
        return !!found;
      },
      { timeout },
    )
    .toBe(true);
  return found!;
}

/** A person presses a button on a message (block_actions). */
export async function fakePress(request: APIRequestContext, p: { user: string; channel: string; ts: string; actionId: string; value: string }): Promise<void> {
  await fakePost(request, "/_fake/press", p);
}

/** The value of the button with this action id on a message with blocks. */
export function buttonValue(message: FakeMessage, actionId: string): string {
  for (const b of (message.blocks ?? []) as { type?: string; elements?: { action_id?: string; value?: string }[] }[]) {
    for (const e of b.elements ?? []) if (e.action_id === actionId && e.value) return e.value;
  }
  throw new Error(`no button ${actionId}`);
}

/** Connects a bot to a fake Slack app over the hub's API, and waits until it is connected. */
export async function connectSlack(request: APIRequestContext, botId: string, app: FakeApp): Promise<void> {
  const res = await request.put(`/api/bots/${botId}/slack`, { data: { appToken: app.appToken, botToken: app.botToken } });
  expect(res.status(), await res.text()).toBe(200);
  await expect
    .poll(async () => ((await (await request.get(`/api/bots/${botId}/slack`)).json()) as { connection: { status: string } | null }).connection?.status, {
      timeout: 15_000,
    })
    .toBe("connected");
}

/** Who the signed-in person is in Slack (their member id). */
export async function setMySlackId(request: APIRequestContext, memberId: string | null): Promise<void> {
  const res = await request.put("/api/me/slack", { data: { slackMemberId: memberId } });
  expect(res.status(), await res.text()).toBe(200);
}

export const SLACK_ACTIONS = {
  allowOnce: "redaktionen_allow_once",
  deny: "redaktionen_deny",
  requestAllow: "redaktionen_request_allow",
  requestDeny: "redaktionen_request_deny",
} as const;
