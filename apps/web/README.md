# web

The Redaktionen app: Next.js 16 (App Router), React 19, TypeScript (strict), Tailwind 4.
It talks only to the hub's API and uses the types in `@redaktionen/shared`. All UI text is Swedish.

## Run

```bash
pnpm dev          # from the repo root: hub (:4000) and app (:3000) together
pnpm dev:web      # only the app; the hub must be running (pnpm dev:hub)
```

Open **http://localhost:3000** — `localhost`, not `127.0.0.1` (see below).

| Env (optional) | Default | Used for |
|---|---|---|
| `HUB_URL` | `http://127.0.0.1:4000` | Where `/api/*` and `/api/ws` are proxied (read at `next dev` start / `next build`). |
| `NEXT_PUBLIC_WS_URL` | – | Only if the WebSocket must bypass the proxy. |
| `NEXT_DIST_DIR` | `.next` | Output dir (the e2e build uses `.next-e2e`). |

`next dev` and `next build` run with `--webpack`: `@redaktionen/shared` is TypeScript source with
NodeNext-style `./x.js` imports, which webpack maps to `.ts` (`experimental.extensionAlias`);
Turbopack in Next 16.5 cannot.

## Cookies and origins

The browser talks to **one origin only**: `http://localhost:3000`.

- REST: the app calls `/api/...`; a Next.js rewrite (`next.config.ts`) proxies it to the hub.
  The hub's `redaktionen_session` cookie (httpOnly, `SameSite=Lax`, no `Domain`) therefore becomes
  a first-party cookie of `localhost`. No CORS is involved at all.
- WebSocket: `ws://localhost:3000/api/ws`, proxied by the same rewrite to the hub's `/ws`
  (Next.js forwards the upgrade, in both `next dev` and `next start`). The browser sends the
  session cookie and `Origin: http://localhost:3000`, which equals the hub's `WEB_ORIGIN`, so the
  coming origin check passes.
- Opening the app on `127.0.0.1:3000` gives a different site: you can sign in, but the socket's
  `Origin` would not match `WEB_ORIGIN`. Use `localhost`, or set `WEB_ORIGIN` to match.

Verified in Chromium: sign-in → REST → WebSocket events (every e2e test depends on it), and
reconnect after the hub restarts.

## Structure

- `src/app` — routes: `/logga-in`, `/` (opens the primary bot), `/bot/[id]` (own bot → chat;
  colleague's bot → public profile), `/vantar` (Väntar på dig), `/kopplingar` (Koppla appar),
  `/fraga/[id]` (one question or hand-over from a bot to another bot), `/anslagstavla` and
  `/anslagstavla/[id]` (the board), `/grupp/[id]` (a group chat). `/bot/[id]?flik=<detaljer|verktyg|
  minne|rutiner|triggers|forslag|samarbete|logg>[&uppdrag=<runId>]` opens the details panel on that tab
  (and, for Logg, that run); the parameters are removed from the URL.
  `?installningar=<allmant|om-dig|notiser|admin|kopplingar|utkorg>` on any page opens that settings
  section (sections a person may not see fall back to Allmänt).
- `src/lib/api.ts` — typed client for every hub route; errors become `ApiError` with the hub's
  Swedish message.
- `src/lib/queries.ts` — the data layer: TanStack Query hooks and cache keys for all server state.
- `src/lib/realtime.ts` + `realtime-cache.ts` — one WebSocket, backoff 1 s → 30 s, every query
  refetched after a reconnect; each event is written into the same query cache the UI reads.
- `src/components` — `shell/` (layout, banners), `sidebar/`, `chat/` (transcript, approval card,
  composer), `details/` (the four tabs), `settings/`, `dialogs/`, `approvals/`, `ui/` (primitives on
  Radix).

The transcript is rendered from `GET /bots/:id/messages` alone: each page carries its messages
plus the runs, tool calls and approval cards they refer to, merged by time. Pages are kept in
time order and load in both directions (`nextBefore` / `nextAfter`); a search hit is opened with
`?around=<id>` and paging continues up and down from there ("Till senaste meddelandet" goes back).
Realtime writes into those pages; a copy of a run with an older `updatedAt` than the one held is
ignored, whether it comes from an event or a fetch (a fetched answer is compared with the cache as
it is when the answer lands), a fetched message that is still streaming never replaces a copy
that is further along, and tool calls and cards of the page's runs that the cache already holds
are kept when the answer lacks them (or has them in an earlier state). Invalidations go through `refresh` (`queries.ts`): TanStack Query does not
cancel a query's first load when it is invalidated, so such a query is invalidated once more after
that load lands; an event for a thread or list whose first load is running does the same
(`refetchIfFirstLoad`). Markdown images in bot text are never loaded:
they become a plain link with the alt text.

**Connectors (milestone 2).** `components/connectors/` is Koppla appar (status per person, connect,
reconnect, disconnect; the hub sends people back to `/kopplingar?connector=&connection=&reason=`,
which is shown once and removed from the URL). `settings/connectors-admin.tsx`, `connector-form.tsx`
(remote servers, and command/stdio servers when GET /settings says `connectorCommandsEnabled`; the
OAuth redirect URL shown is the hub's `oauthRedirectUri`), `connector-usage.tsx` (who is affected,
from `/admin/connectors/:id/usage`, before a delete or an address/sign-in change) and
`tool-review.tsx` (class and categories per tool, `changedSinceReview` with the previous
description, bulk and keyboard review; Skriv preselects "Skickar något utanför Redaktionen") are
Admin → Kopplingar. The bot's Verktyg tab groups tools per connector with the access level and
lists what the model is `offered`. A connector tool call that could not run gets an action on its
row from `ToolCall.errorCode` (sign in again, connect, or turned off by an admin). Edited approval
arguments that the hub rejects are marked at the field from `error.fields` (JSON pointers).
`connector.changed` / `connection.updated` events patch or invalidate the connector and tool
queries. Secrets, headers and environment values are write-only in every form.

**Bot asks bot (milestone 3, step A).** An `ask_bot` call in the asker's thread is an
`exchanges/exchange-row.tsx` row ("Ekonomi frågade Sälj (Fredriks bot)") with the exchange's status,
expanding to question, context (underlag) and answer; refusals are explained from the `ask_*` error
code (`labels.ts` `askReason`). A run parked on another bot (`Run.waitingForExchangeId`) shows its
status line as work, never as "needs you". `/fraga/[id]` (`exchange-page.tsx`) shows the recipient's
owner the bot's steps with the chat's own message, tool-row and approval-card components (no
composer); the asker's owner gets question, context, status, answer and cost only (`detail: null`).
Approval cards with `exchangeId` live there and in Väntar på dig, never in the bot's DM (the DM shows a
notice linking to the exchange); `reason: "asked_by_other"` explains why and has no Tillåt alltid.
Väntar på dig is `GET /inbox` (approvals, colleagues' questions with Tillåt en gång / Tillåt alltid /
Neka with an optional reason, connectors needing sign-in); the sidebar count follows `inbox.updated`.
`exchange.updated` patches and refetches the exchange; `approval.*` with an `exchangeId` and
`exchange.activity` (something happened in the exchange's thread) refetch it. The details panel
has a Samarbete tab (`details/collaboration-tab.tsx`: who may ask, and the list of colleagues/bots
with Tillåt or Fråga varje gång); the Logg tab lists questions asked and received.

**Hand-over, board and groups (milestone 3).** A `hand_off` call is an `exchanges/handoff-row.tsx` row
at the sender ("Ekonomi lämnade över till Sälj", summary, what remains, files, status from
`exchangeStatusLabel`); the recipient's thread starts with a `kind: "handoff"` message
(`chat/special-messages.tsx`). A colleague's hand-over waiting for permission uses the ask card with
hand-over wording, and the Logg tab separates Frågor and Överlämningar. `components/board/` is the
board: filters (status, type, area, text), 30 per page with "Visa fler",
live through `board.*` events, "Innehåll utifrån" on tainted posts and comments. Actions on a post are
shown only where the hub would allow them (`boardRights` in `board-parts.tsx`: take when open;
release/done/reopen for the author, the taker or an admin; delete for the author or an admin; give to
a bot). A post given to a bot appears in its thread as a `board_post` card. `components/groups/` is
group chat: the sidebar lists groups with unread count and who is answering, the new-group dialog
takes 2–6 bots and an editable suggested name, the thread (`useGroupMessages`, same paging as a DM)
shows the speaker per message, system rows, who answers and why (`Message.addressing`) and the
queue; the composer has an @ list (arrow keys, Enter/Tab, Escape) and Stopp empties the queue.
Runs, tool calls and cards with a `groupId` are routed to the group thread, never to a DM
(`runThreadKey` in `queries.ts`); group approval cards in Väntar på dig link to the group.
Settings: rename or back to the suggested name, add/remove members within 2–6, archive, delete.
Väntar på dig says who a card in an exchange works for (`asker`) and names the group of a group card
(`group`). `Bot.status` counts cards in every thread, so the DM header only says "Väntar på ditt
godkännande" for a card in the DM; for a card in a group or an exchange (or a colleague's question
waiting for permission) it says where, with a line under the header linking there.
Connectors with auth `none` or `shared_secret` are shared: they are connected for everyone and show
no Koppla/Koppla från. In the connector form the header prefix is Standard (`null`), Inget prefix
(`""`) or Eget prefix.

**Proactivity (milestone 4).** `components/proactive/`: the details panel has Rutiner, Triggers and
Förslag tabs. Rutiner: plain text → `POST /bots/:id/routines/parse` → an editable proposal
(`routine-editor.tsx`, `schedule-editor.tsx`: weekdays and times, day of month, interval ≥ 15 min,
delivery, tier); the hub's 422 explanation is shown for text it cannot read. The list has Kör nu,
pause/resume, edit and delete, and a history whose "Visa uppdraget" opens Logg on that run. Triggers:
webhooks (URL and secret shown once with copy buttons and the signing rule, rotate, pause, test event,
history) and board triggers (area, kind, words; history; pause). Förslag: the scan's settings
(on/off, schedule, proactive budget, urgent rule), Kör nu with history, the day's top five and "Fler",
and the "föreslå inte sånt här" list. `suggestion-card.tsx` is used there and in Väntar på dig:
title, why, sources as plain links (http/https only, `rel="noopener noreferrer nofollow"`, never
fetched or embedded), action; Godta (Standard/Tung), Avfärda (optionally a rule in own words),
Senare (presets or a time), Gör till rutin (the hub's proposal, or a schedule of your own when the
action has no time). Routines paused after three failures are cards in Väntar på dig. New message
kinds (routine, webhook, board_trigger, suggestion, brief) are cards in the thread
(`automation-messages.tsx`); outside data is marked "Innehåll utifrån". Model tiers: Detaljer has a
model and a fallback per tier, a lock (tier or model) and the self-check mode, each with a sentence
of explanation; the composer has Auto/Lätt/Standard/Tung per message; under each final answer
`run-info.tsx` shows tier and model and expands to why, fallback and self-check; a superseded draft
is collapsed as "Utkast som rättades". The bell in the sidebar (`sidebar/notification-bell.tsx`) lists
notifications with links (approval → Väntar på dig, suggestion/routine/run → the bot's tab, connector
→ Koppla appar, brief → the main bot) and marks read; Inställningar → Notiser och brief has working
hours, kinds (approvals and errors locked on), per-bot overrides, the brief on/off and time, and
"Kör brief nu". New lists follow the same race rules: `proactive-queries.ts` merges by `updatedAt`,
keeps deleted ids as tombstones, never moves a history row or a brief backwards, and keeps read
marks made here when an older list arrives.

## Tests

```bash
pnpm test:e2e                 # from the repo root or apps/web
E2E_SKIP_BUILD=1 pnpm test:e2e   # reuse the last build
SHOTS_DIR=/tmp/shots pnpm --filter web exec playwright test zz-screenshots   # design screenshots
```

Only PostgreSQL must be running. The run starts its own hub on `:4100` against a freshly created
database `redaktionen_e2e` (`e2e/start-hub.sh`) and a production build of the app on
`http://localhost:3100` (`e2e/start-web.sh`), so a dev setup on 3000/4000 is not touched.
The e2e hub runs under a restart loop so the reconnect test can kill it (`e2e/hub-control.ts`);
the provider test runs its own fake OpenAI-compatible server (`e2e/fake-openai.ts`). The connector
tests (19–30) run fake MCP servers built on `@modelcontextprotocol/sdk` (`e2e/fake-mcp.ts`: no
auth, keys, or OAuth 2.1 with a consent page; `e2e/fake-mcp-stdio.mjs` for the command connector,
which is why the e2e hub runs with `CONNECTOR_COMMANDS_ENABLED=true`) and drive tool calls through
the fake provider's `fejk-verktyg` model ("anropa <verktyg> {json}"; a full `<slug>__<tool>` name is
called even when not offered, to test the hub's refusals); test 24 uses the hub's demo model.
The bot-asks-bot tests (31–34) use the demo model's "fråga <bot>: <fråga>" and, for context and a
writing tool inside an exchange, `fejk-verktyg` ("anropa ask_bot {…}", "anropa send_email {…}"),
with Martin and Fredrik in two browser contexts.
The tool model takes several steps in one message ("anropa board_read {} sedan anropa board_post
{…}"), used for tainted board posts and for a hand-over with files. Tests 29 and 32 record the app's
requests and realtime events (`e2e/diagnose.ts`) and attach them, with the hub's own answer, if
their check fails.
Tests 35–37 use the demo model: "lämna över till <bot>: <sammanfattning> återstår: <rest>" (a summary
containing "avböj" makes the recipient decline), "anslå <rubrik>: <text>", and in a group
"skicka vidare till <bot>" / "bolla med <bot>" (the loop guard stops after 6 turns) and
"radera fil <x>" for an approval card.
Tests 38–42 cover milestone 4 with the demo model ("underkänn" fails a self-check when it is
"Alltid", "rutin: <när>: <vad>" proposes a routine, a scan turns the newest board post in the bot's
area into a suggestion) and the fake provider (`fejk-trasig` answers 503, for the fallback model and
for a routine that fails three times; `fejk-verktyg` makes a suggestion with links). Webhook events
are signed in the test with `node:crypto`. `e2e/proactive-helpers.ts` makes every hour a working hour
for the signed-in person (notifications are held outside working hours) and has `sendAndWait`, which
waits for the run line under the answer (it appears only when the run has ended).
Playwright 1.63.0; set `PW_CHROMIUM_PATH` if the browser is not found.
