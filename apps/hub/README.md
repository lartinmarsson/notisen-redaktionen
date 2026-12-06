# hub

The service that owns everything in Redaktionen: REST API, WebSocket, agent engine, tool
gateway, memory and the activity log. Fastify 5, PostgreSQL 16 via Drizzle, Vitest.

**The contract lives in `packages/shared`** (`@redaktionen/shared`). Every request body,
response body and realtime event below is a zod schema there, with its TypeScript type
inferred from it (`FooSchema` → `type Foo`). The web app should import those, not re-declare
them. The schema names are given for each route.

## Layout

```
src/
  server.ts            entry point (loads ../../.env, listens on HOST:PORT)
  app.ts               buildApp(): wires context, plugins, routes, error handling
  config.ts            env → Config (zod-validated)
  context.ts           AppContext passed to routes, engine, gateway and tools
  auth/                session layer (sessions.ts) + AUTH_MODE=dev sign-in (dev.ts)
  db/                  schema.ts (Drizzle), migrate, seed; SQL migrations in ../drizzle
  engine/              the agent loop (engine.ts) behind AgentEngine (types.ts);
                       prompt.ts, history.ts, state.ts (persisted run state), signals.ts
  gateway/             ToolGateway (the only path to tools), rules.ts, wrap.ts, tools/
  connectors/          MCP connectors: service.ts (config, connections, sync, review, bot
                       access, connector tools), pool.ts (MCP sessions), oauth.ts,
                       classify.ts (untrusted metadata → suggestion), result.ts
  providers/           ModelProvider interface, openai-compatible, demo (mock), registry
  email/               EmailTransport + dev-outbox
  realtime/            in-process fan-out (hub.ts) + /ws route
  routes/              HTTP routes by area
  services/            data access shared by routes/engine (bots, messages, memory, …)
  lib/                 crypto (AES-256-GCM), ssrf guard, redaction, errors, time
test/                  Vitest integration tests (real HTTP + WS against redaktionen_test)
```

## Conventions

- JSON in and out. Ids are UUIDs, timestamps ISO 8601 (UTC).
- Auth: httpOnly cookie `redaktionen_session` set by `POST /auth/dev-login`. Send requests with
  credentials (`fetch(..., { credentials: "include" })`). CORS allows `WEB_ORIGIN`
  (default `http://localhost:3000`) with credentials.
- Errors: always `ErrorBodySchema` → `{ "error": { "code": ErrorCode, "message": string } }`,
  `message` in Swedish, ready to show. Codes: `bad_request`, `validation_error`, `unauthorized`
  (401, not logged in), `forbidden` (403), `not_found` (404), `conflict` (409),
  `bot_limit_reached` (409), `provider_error` (502), `internal_error` (500). Invalid tool
  arguments in an edited approval (400 `validation_error`) also carry
  `error.fields: [{ path, message }]` — `path` a JSON pointer (`"/to"`, `"/items/0/email"`,
  `""` for the whole object), `message` Swedish.
- Visibility: a colleague's bot exists for you (public profile), but its contents are private:
  bot sub-resources (messages, runs, tools, memory) answer **403**. Things addressed by their
  own id that you may not see (a run, an approval, a memory note) answer **404**.
- `AUTH_MODE=dev` refuses to start unless `HOST` is loopback (`127.0.0.1`, `::1`,
  `localhost`), or `DEV_AUTH_ALLOW_REMOTE=true` is set explicitly.
- Admins can change settings, providers/models, flip the emergency stop, read events and pause
  any bot. They can never read another user's messages, memory or runs.

## Routes

### System and auth

| Method | Path | Body → Response | Notes |
|---|---|---|---|
| GET | `/health` | → `HealthResponse` | No auth. 503 if the DB is down. |
| GET | `/auth/dev-users` | → `DevUsersResponse` | `AUTH_MODE=dev` only. No auth. |
| POST | `/auth/dev-login` | `DevLoginRequest` → `MeResponse` | Sets the session cookie. First login creates the primary bot "Redaktören". |
| GET | `/auth/me` | → `MeResponse` | 401 when not logged in. |
| POST | `/auth/logout` | → `OkResponse` | Clears the cookie and deletes the session. |
| GET | `/users` | → `UsersResponse` | All users (colleagues). |
| GET | `/settings` | → `SettingsResponse` | Read-only for everyone: `settings` (emergency stop state, cap, default model) and `authMode` (`"dev"` today), so the app need not probe `/auth/dev-users`. The admin settings routes return `authMode` too. For admins (here and on the admin settings routes) also `connectorCommandsEnabled` and `oauthRedirectUri` (the redirect URL the hub actually uses); absent for others. |
| GET | `/models` | → `ModelsResponse` | Enabled models on enabled providers, for choosing a bot's model. |
| GET | `/dev/outbox` | → `OutboxResponse` | `AUTH_MODE=dev` only: mail sent by your bots through the dev-outbox transport. |

### Bots

| Method | Path | Body → Response | Who |
|---|---|---|---|
| GET | `/bots` | → `BotsResponse` | Your own bots (incl. archived), primary and pinned first. |
| GET | `/bots/colleagues` | → `ColleagueBotsResponse` | Other people's non-archived bots, `BotPublic` only. `BotPublic.archived` lets a client drop a bot when `bot.public_updated` says it was archived, without refetching. |
| POST | `/bots` | `CreateBotRequest` → `BotResponse` (201) | Name 2–30 chars, unique per owner (case-insensitive, 409). Model defaults to the admin's default model, else the demo model. 409 `bot_limit_reached` when you already have `botCapPerUser` non-archived bots. |
| GET | `/bots/:id` | → `BotResponse` (owner) or `BotPublicResponse` (others) | |
| PATCH | `/bots/:id` | `UpdateBotRequest` → `BotResponse` | Owner. Changing `modelId` never touches memory or history. `isPrimary: true` unsets your other primary. |
| POST | `/bots/:id/pause` | → `OkResponse` | Owner or admin. A paused bot starts no runs; an active run is stopped. |
| POST | `/bots/:id/resume` | → `OkResponse` | Owner or admin. |
| POST | `/bots/:id/archive` | → `BotResponse` | Owner. Stops active runs; archived bots start no runs. |
| POST | `/bots/:id/unarchive` | → `BotResponse` | Owner. 409 `bot_limit_reached` if it would exceed the cap (archived bots do not count toward it). |
| POST | `/bots/:id/read` | → `BotResponse` | Owner. Marks the thread read up to now (`unreadCount` becomes 0) and emits `bot.updated`. |
| DELETE | `/bots/:id` | `DeleteBotRequest` (`{confirmName}`) → `OkResponse` | Owner. `confirmName` must equal the name exactly (400 otherwise). Deletes the thread, messages, runs, bot-scope memory, rules, approvals. Events stay. |
| GET | `/bots/:id/tools` | → `BotToolsResponse` | Owner. Every tool with class, categories, JSON-schema parameters and the bot's effective rule. |
| PUT | `/bots/:id/tools/:tool` | `UpdateToolRuleRequest` → `BotToolResponse` | Owner. `rule`: `allow` \| `ask` \| `ask_once_per_run` \| `block`; `enabled`. Never-allowed categories stay refused whatever is stored. |

`Bot.attention` is true while the bot waits for approval or is in error. `Bot.spentTodayUsd`
is today's cost (calendar day, Europe/Stockholm). `Bot.unreadCount` (owner only) is the number
of bot and system messages after the owner's read marker for the thread; every new bot or
system message emits `bot.updated` with the new count, and `POST /bots/:id/messages` and
`POST /bots/:id/read` move the marker to now. `hidden` is only a sidebar preference: hidden
bots keep working and colleagues still see them.

### Thread and messages (one private thread per bot)

| Method | Path | Body → Response | Who |
|---|---|---|---|
| GET | `/bots/:id/messages?limit=1..100` and at most one of `before=` / `after=` / `around=<messageId>` | → `MessagesResponse` | Owner. Oldest first. See "History pages" below. |
| GET | `/bots/:id/messages/search?q=&limit=` | → `SearchMessagesResponse` | Owner. Postgres full-text search (`swedish`, `websearch_to_tsquery` syntax), best match first. |
| POST | `/bots/:id/messages` | `SendMessageRequest` → `SendMessageResponse` (201) | Owner. Also marks the thread read. See below. |
| POST | `/messages/:id/feedback` | `FeedbackRequest` → `FeedbackResponse` | Owner of the bot; bot messages only. A new thumbs-down makes the bot post a short Swedish question (`followUp`). |

History pages (`GET /bots/:id/messages`):
- no cursor → the newest `limit` messages; `before=<id>` → the `limit` messages just older;
  `after=<id>` → the `limit` messages just newer; `around=<id>` → a window of `limit` messages
  centred on that message (half before, the rest after; room unused on one side goes to the
  other). Use `around` to jump to a search hit. More than one cursor, or a cursor from another
  thread, is a 400.
- `nextBefore` / `nextAfter` are the ids to pass as `before` / `after` for the next page in
  either direction, null at the start / end of the thread. Paging is keyset on
  `(createdAt, id)` with the cursor's timestamp compared inside Postgres (microseconds), so
  messages sharing a timestamp are never skipped or repeated at a page boundary.
- `runs`, `toolCalls` and `approvals` hold every run referenced by a message on the page
  (`message.runId`), with all its tool calls and approval cards, oldest first — the same data
  as `GET /runs/:id` and `GET /approvals`, so one response renders a page of the timeline.
- `Message.steered` is true (and persisted) for a user message handed to an already active
  run; every tab and a reload see it, not only the sending tab.

Sending a message:
- no active run in the thread → a new run starts (`runId`, `steered: false`);
- a run is active → the message is handed to that run and injected before its next model call
  (`runId` of that run, `steered: true`). There are never two active runs in one thread
  (also enforced by a unique index);
- the run is parked on an approval → the open approval closes as declined ("ett nytt
  meddelande skickades") and the run resumes with the new message;
- paused / archived bot, no model, daily budget reached or emergency stop → the message is
  stored, `runId: null`, and a Swedish system message explaining why is posted.

### Runs and activity

| Method | Path | Body → Response | Who |
|---|---|---|---|
| GET | `/bots/:id/runs?limit=` | → `RunsResponse` | Owner. Newest first: status, status line, model, steps, tokens, cost, `costEstimated`. |
| GET | `/runs/:id` | → `RunDetailResponse` | Owner (404 for anyone else). Includes every tool call (`ToolCall`: tool, class, categories, redacted arguments, outcome, duration, error). |
| POST | `/runs/:id/stop` | → `StopRunResponse` | Owner. Aborts the model call and any pending tool; completed actions are not undone; partial text is kept with message status `stopped`. |
| GET | `/bots/:id/events?cursor=&limit=` | → `ActivityResponse` | Owner or admin. Newest first. See paging below. |

Activity paging (`/bots/:id/events` and `/admin/events`): pass the response's opaque
`nextCursor` as `cursor` (null on the last page). Order and paging are by `(createdAt, id)`, so
events sharing a timestamp are neither skipped nor repeated. The older `before=<iso timestamp>`
still works (events strictly older than that time) but cannot page reliably through events that
share a timestamp; it is ignored when `cursor` is given. A malformed cursor is a 400.

`Run.updatedAt` moves forward on every change to the run (a database trigger on `runs`, strictly
increasing at millisecond resolution). It is in every `Run` payload, including `run.updated`; a
copy older than the one a client holds is stale and can be discarded.

Run statuses: `queued` → `running` ⇄ `waiting_approval` → `completed` \| `failed` \| `stopped`.
A failed run sets the bot to `error` and posts `Uppdraget misslyckades: …`; the next completed
run clears it.

### Approvals

| Method | Path | Body → Response | Who |
|---|---|---|---|
| GET | `/approvals?status=&botId=` | → `ApprovalsResponse` | Your own approvals, newest first. |
| GET | `/approvals/:id` | → `ApprovalResponse` | Owner (404 for anyone else). |
| POST | `/approvals/:id/decision` | `DecideApprovalRequest` → `ApprovalResponse` | Owner only (404 otherwise; 409 if already decided). |

`decision`: `allow_once`, `allow_always` (also stores rule `allow` for that bot+tool) or
`deny` (the model is told the owner declined and must not retry in this run).
`Approval.reason` is `rule` (the bot's rule asked) or `external_content` (see below); for
`external_content`, `allow_always` applies to this call only and stores no rule
(`resolutionNote` says so). With
`allow_once`/`allow_always` you may send `arguments`: they are validated against the tool's
schema (400 if invalid) and are exactly what executes. `summary` is the Swedish card text;
`arguments` the exact arguments. Approvals expire after `APPROVAL_TTL_HOURS` (24): the run
then ends (`stopped`) with a message that the task is waiting.

### Memory

| Method | Path | Body → Response | Who |
|---|---|---|---|
| GET | `/memory?botId=&scope=` | → `MemoryResponse` | Your active notes (superseded ones hidden). With `botId`: what that bot sees (your `user` notes + its `bot` notes). Each note has `sourceMessageId`, `sourceExcerpt`, `sourceAt`. |
| PATCH | `/memory/:id` | `UpdateMemoryRequest` → `MemoryNoteResponse` | Owner (404 for anyone else). |
| DELETE | `/memory/:id` | → `OkResponse` | Owner (404 for anyone else). |

Bots write memory themselves with the `remember` tool — only in runs started by a person's
message, with that message as the source. `remember` with `replaces` supersedes the old note.

**Outside content never becomes memory silently (M-04, G-07).** Tools that return content from
outside the system are flagged `returnsExternalContent` (`web_fetch`, `read_file`; future
connector reads too). Once one has returned successfully in a run, the run is *tainted*
(`runs.state.tainted`, so it survives a restart). In a tainted run `remember` and `forget`
always park for the owner's approval — whatever the bot's rule, including `allow` or an
earlier "allow always" — with `reason: "external_content"` and a card that starts with
"Uppdraget har läst innehåll utifrån …" and shows the exact note text (for `forget`, the text
of the note to be forgotten).

### Admin (role `admin`, 403 otherwise)

| Method | Path | Body → Response |
|---|---|---|
| GET | `/admin/settings` | → `SettingsResponse` |
| PATCH | `/admin/settings` | `UpdateSettingsRequest` (`botCapPerUser`, `defaultModelId`) → `SettingsResponse` |
| POST | `/admin/emergency-stop` | `EmergencyStopRequest` (`{active}`) → `SettingsResponse`. `true` aborts every active and parked run and blocks new ones until set back to `false`. |
| GET | `/admin/providers` | → `ProvidersResponse` (`hasApiKey` only — keys are never returned) |
| POST | `/admin/providers` | `CreateProviderRequest` → `ProviderResponse` (201). Always `openai-compatible`. |
| PATCH | `/admin/providers/:id` | `UpdateProviderRequest` → `ProviderResponse` (`apiKey`: string sets, `null` clears, omitted keeps) |
| DELETE | `/admin/providers/:id` | → `OkResponse` (its models go; bots on them get no model) |
| POST | `/admin/providers/:id/sync-models` | → `SyncModelsResponse`. Calls `GET {baseUrl}/models`, adds missing models (prices 0 — set them after). 502 `provider_error` if the provider fails. |
| GET | `/admin/models` | → `ModelsResponse` (all, incl. disabled) |
| POST | `/admin/models` | `CreateModelRequest` → `ModelResponse` (201; upserts on provider+name) |
| PATCH | `/admin/models/:id` | `UpdateModelRequest` → `ModelResponse` |
| DELETE | `/admin/models/:id` | → `OkResponse` |
| GET | `/admin/events?botId=&cursor=&limit=` | → `ActivityResponse` (everything; `before=<iso>` still accepted) |

## Realtime: `GET /ws`

One WebSocket per logged-in session, authenticated by the session cookie (closed with code
4401 without one). A handshake with an `Origin` header other than `WEB_ORIGIN` is refused with
HTTP 403 before the upgrade; a missing `Origin` (non-browser clients) is allowed. Server → client only; every message is one `RealtimeEvent`
(`RealtimeEventSchema`, discriminated on `type`):

| type | Payload | Sent to |
|---|---|---|
| `hello` | `userId` | you, on connect |
| `message.created` | `botId`, `message` | owner |
| `message.delta` | `botId`, `threadId`, `messageId`, `delta` | owner — append to the message text |
| `message.completed` | `botId`, `message` (final text and status) | owner |
| `run.updated` | `botId`, `run` (status, status line, tokens, cost, `updatedAt`) | owner — ignore it if you hold a newer `updatedAt` |
| `tool_call.started` / `tool_call.finished` | `botId`, `toolCall` | owner |
| `approval.created` / `approval.resolved` | `botId`, `approval` | owner |
| `bot.updated` | `bot` (full `Bot`: status, attention, unreadCount, …) | owner — also on every new bot/system message |
| `bot.public_updated` | `bot` (`BotPublic`, incl. `archived`) | everyone else |
| `bot.deleted` | `botId`, `ownerId` | everyone |
| `memory.changed` | `change`, `noteId`, `botId` | owner — refetch `GET /memory` |
| `system.emergency_stop` | `active` | everyone |
| `connector.changed` | `connectorId`, `deleted` | everyone — a connector was added, changed, synced, had a tool reviewed or was deleted; refetch `GET /connectors` (and bot tool lists) |
| `connection.updated` | `connectorId`, `status`, `statusMessage` | that person only — their own connection changed (`connected`, `needs_auth`, `not_connected`, `disabled`) |

## Engine, gateway and tools

- A run: build context (Swedish system prompt with bot identity, owner, Stockholm time,
  standing rules and memory notes with ids; recent thread messages trimmed to
  `CONTEXT_HISTORY_TOKENS`) → stream the model → tool calls go one by one through the gateway
  → results go back wrapped as untrusted data (`<verktygsresultat …>`) → repeat until the model
  answers without tool calls or 25 steps.
- Run state (`runs.state`) is saved after every step. On boot, runs that were `running` are
  marked failed with a Swedish explanation; parked runs whose approval was decided resume.
- Before every model call: steering messages are injected, then emergency stop, pause and the
  daily budget are checked.
- Gateway order: unknown tool → never-allowed category (`move_money`, `change_security`,
  `trade_securities`: refused, no approval possible) → connector checks (connector enabled,
  tool still offered, bot access, owner connected; owner must sign in again → the bot says so in
  the thread) → disabled → `block` → argument validation
  → memory write in a tainted run (always approval + park) → `ask`/`ask_once_per_run`
  (approval + park) → execute. Every call is stored in `tool_calls`
  with secret-looking values replaced by `[dold]`, and logged as a `tool.called` event (no
  arguments in events).
- Defaults: `read` → allow; `write` with `send_external`/`pay_or_book`/`sign`/`delete` → ask;
  other writes → allow.

| Tool | Class | Categories | Notes |
|---|---|---|---|
| `remember` | write | – | `{text, scope: "user"\|"bot", replaces?}`; writes memory (always asked in a tainted run) |
| `forget` | write | – | `{noteId}`; writes memory (always asked in a tainted run) |
| `get_current_time` | read | – | |
| `web_fetch` | read | – | returns external content (taints the run); http(s) only; private/loopback/link-local refused (also after redirects, DNS pinned); 10 s, 1 MB, 20 000 chars |
| `list_files`, `read_file` | read | – | `read_file` returns external content (taints the run); per-user workspace `DATA_DIR/workspaces/<userId>` shared by the user's bots |
| `write_file` | write | – | |
| `delete_file` | write | `delete` | |
| `send_email` | write | `send_external` | `{to, subject, body}` via `EMAIL_TRANSPORT` (`dev-outbox`) |

Connector tools (see "Connectors" below) go through the same gateway; they always return
external content, and their default rule is the usual one from class and categories: an
unreviewed tool counts as write + `send_external` and asks; a reviewed read tool is allowed; a
reviewed write tool asks when it has an approval category (`send_external`, `pay_or_book`,
`sign`, `delete`) and is allowed without one (e.g. "skapa utkast").

Every tool call records `errorCode` (`ToolCallErrorCodeSchema`) next to the Swedish `error`:
`unknown_tool`, `forbidden`, `tool_disabled`, `tool_blocked`, `invalid_json`,
`invalid_arguments`, `refused`, `tool_failed`, and for connectors `connector_needs_auth`,
`connector_not_connected`, `connector_disabled`, `connector_no_access`, `connector_read_only`,
`connector_tool_unavailable`, `connector_unreachable`, `connector_timeout`,
`connector_connection_lost`, `connector_error`. Null when the call ran, was denied or was
stopped (the `outcome` says so). Argument validation messages are Swedish (zod's Swedish
locale for built-in tools; a translation of Ajv's keywords for connector tools).

Adding a tool: create it with `defineTool` in `src/gateway/tools/` and add it to
`builtinTools()`. Adding a mail transport: implement `EmailTransport` in `src/email/` and
select it in `createEmailTransport`.

## Connectors (milestone 2: "Koppla appar")

Bots get outside tools by connecting **MCP servers** (client: `@modelcontextprotocol/sdk`).
An admin adds a connector once; each person connects their own account; a bot only ever calls
a connector with **its owner's** credentials (S-05), and only if the owner has connected and
gave the bot access. Every call goes through the gateway.

**Kinds and auth.**
- `remote`: an MCP server URL. Transport `auto` (default) tries Streamable HTTP and falls back
  to legacy HTTP+SSE when the server rejects it (4xx) or the connection fails; the one that
  worked is remembered (`detectedTransport`). `streamable_http` / `sse` force one. Optional
  static headers (values encrypted).
- `command`: a local stdio server the hub starts — `command`, `args`, `env` (values encrypted).
  It runs programs on the hub's machine, so it is refused unless the hub runs with
  `CONNECTOR_COMMANDS_ENABLED=true`, and only admins can create it. One process per
  (connector, person). Auth `none` or `user_secret` (the person's key goes into the
  `userSecretEnv` variable).
- Auth modes: `none`; `shared_secret` (one value the admin enters, sent as
  `<headerName>: <prefix> <value>`, default `Authorization: Bearer …`, used for everyone);
  `user_secret` (each person enters their own key, same header rules; the key is tried
  against the server when entered and refused if the server answers 401); `oauth` (each person
  signs in, below).
- `auth.prefix` (shared_secret / user_secret): omitted or `null` = the default — `Bearer` when
  the header is `Authorization`, no prefix for any other header; `""` (empty string) = no
  prefix, the value is sent as is; any other text is sent before the value (`<prefix> <value>`).
  On update, an omitted prefix keeps the stored one unless the mode or header changes (then the
  default applies). Responses show the prefix actually sent: `""` for none, `null` only for
  modes without a secret header.
- `none` and `shared_secret` are connected for everyone without a click: no per-person row,
  status `connected` whenever the connector is enabled, and they cannot be disconnected
  (`DELETE /connectors/:id/connection` → 400; `POST /connectors/:id/connect` is accepted and
  stores nothing). Which bots may use them is still set per bot (default off).
- Secrets — headers, shared secret, client secret, registered client secret, env values,
  personal keys, access and refresh tokens, PKCE verifiers — are stored with AES-256-GCM
  (`SECRETS_KEY`) and never returned by the API or written to events.

**OAuth 2.1** (built from the SDK's `discoverOAuthServerInfo`, `registerClient`,
`startAuthorization`, `exchangeAuthorization`, `refreshAuthorization`):
1. `POST /connectors/:id/connect` discovers the authorization server (protected-resource
   metadata → authorization-server metadata), registers the hub as a client with dynamic
   client registration if the server offers it (stored per connector, encrypted) or uses the
   admin-entered client id/secret, and returns `authorizationUrl` (code flow, PKCE S256,
   `state`, `resource` when the server publishes protected-resource metadata, `scope` if set).
2. The provider redirects the browser to the hub's callback, which exchanges the code, stores
   the tokens for that person and connector, and redirects to `CONNECTOR_RETURN_URL` with
   `?connector=<id>&connection=connected` or `&connection=error&reason=<code>`
   (`invalid_state`, `expired`, `wrong_session`, `denied`, `provider_error`,
   `exchange_failed`, `missing_state`).
3. `state` is random, stored hashed, single use (deleted on first use, whatever the result),
   bound to the person **and** the browser session that started the sign-in, and expires after
   10 minutes. While a first sign-in is unfinished the person's status is `needs_auth`
   ("Inloggningen påbörjades men har inte slutförts."); an existing connection stays
   `connected` until the new sign-in completes. Expired states are deleted by the hub's
   periodic sweep (every minute, with approval expiry, and at startup).
4. Access tokens are refreshed shortly before they expire and once more if the server answers
   401. When refresh fails (revoked/expired refresh token), the connection becomes `needs_auth`,
   a `connection.needs_auth` event is logged, `connection.updated` goes to the person, every bot
   of theirs with access gets `attention: true` and the connector in `connectorsNeedingAuth`
   (`bot.updated`), and a bot that tries to use it posts in its thread (once per run) that the
   app must be reconnected.
5. `DELETE /connectors/:id/connection` revokes the tokens at the server when it has a
   revocation endpoint (best effort), deletes them and closes the person's session.

**Addresses (SSRF).** Admins are trusted to point a connector at an internal address (the
company's own MCP servers on a private network), but a remote server must not be able to steer
the hub at internal addresses through what it publishes:
- A remote connector URL must be `https`, unless every address its host resolves to is
  loopback or private — then `http` is allowed too. A name that does not resolve counts as
  public. Checked on create and update (400 with a Swedish message).
- When the connector's URL resolves to a public address, every URL the hub learns from the
  server and calls — protected-resource and authorization-server metadata, the authorization
  server, authorization/token/registration/revocation endpoints — must be `https` and resolve
  only to public addresses (`lib/ssrf.ts`), checked before each request and again for cached
  metadata; requests connect only to the checked addresses (DNS pinned) and do not follow
  redirects to other origins. Otherwise the sign-in fails with a Swedish error naming the
  endpoint, e.g. "Servern pekar tokenadressen till en intern eller privat adress (…)".
- The authorization URL handed to the browser must be `http` or `https`.
- A connector on an internal address is not restricted (it is the admin's own network).
- The MCP traffic itself goes to the admin-entered URL only.
The resolver and transport sit behind `ConnectorNet` (`connectors/net.ts`); tests inject
their own to simulate public hosts without weakening the checks.

**Redirect URL to register with an OAuth app:** `OAUTH_REDIRECT_URI`, default
`${WEB_ORIGIN}/api/connectors/oauth/callback` — e.g. `http://localhost:3000/api/connectors/oauth/callback`
locally. The app proxies `/api/*` to the hub, so the callback arrives with the session cookie.
If the hub is reached directly instead, set `OAUTH_REDIRECT_URI=<hub origin>/connectors/oauth/callback`.
With dynamic registration the hub registers exactly this URL itself. Changing it makes the hub
register again on the next sign-in.

**Tools, classification and review.** After a connector is added (`none`/`shared_secret`:
immediately; `user_secret`/`oauth`: when the first person connects) and on
`POST /admin/connectors/:id/sync`, the hub lists the server's tools and stores name,
description (control characters stripped, ≤ 2000 chars), input schema (≤ 32 000 chars),
annotations, at most 100 tools per connector. The server's annotations are only a
*suggestion* (`readOnlyHint: true` → `read`; otherwise `write` + `send_external`, plus `delete`
with `destructiveHint: true`). **Until an admin reviews a tool it is handled as
`write` + `send_external`** — it always asks and is not available under `read` access —
whatever the server claims. An admin sets `toolClass` and `categories` (which marks it
reviewed), and may map a tool to a never-allowed category: it is then refused like any other.
If a later sync or a `tools/list_changed` notification shows that a tool's description, schema
or annotations changed, it drops back to unreviewed and `connector.tool_changed` is logged.
Tools a server stops listing become `available: false` (kept, not offered).

**Per bot.** Access per connector: `off` (default), `read` (only reviewed read tools) or
`read_write`. Model-facing names are `<slug>__<tool>` (only `[a-zA-Z0-9_-]`, ≤ 64 chars;
long or odd names get a short hash). The usual per-tool `enabled`/`rule` applies
(`PUT /bots/:id/tools/<slug>__<tool>`).

**Execution.** One MCP session per (connector, person), reused and closed after
`MCP_SESSION_IDLE_MS` idle, on disconnect, on connector change/delete and on shutdown; a stale
session (404) is replaced and the call retried once; a dead connection fails the call
("Anslutningen … bröts") and the next call reconnects. Calls time out after
`MCP_TOOL_TIMEOUT_MS`; the stop button cancels the call (MCP cancellation). `isError` results
become tool errors. Text is capped at `MCP_RESULT_MAX_CHARS`; images, audio and resources
become a short note. Every result — and an error text from the server — is external content:
wrapped as untrusted data and it taints the run (memory writes then need approval). The hub
declares no client capabilities: sampling, elicitation and roots requests are answered "method
not found". A `tools/list_changed` notification triggers a sync. Prompts and resources are not
used.

**Status per person** (`Connector.status`): `not_connected`, `needs_auth`, `connected`,
`disabled` (admin turned it off). Nobody can see another person's status or credentials.

| Method | Path | Body → Response | Who |
|---|---|---|---|
| GET | `/admin/connectors` | → `AdminConnectorsResponse` | Admin |
| POST | `/admin/connectors` | `CreateConnectorRequest` → `CreateConnectorResponse` (201) | Admin. Syncs right away for `none`/`shared_secret`; `sync` is `{ok, error, added, changed, removed}` (still 201 when it failed; `lastSyncError` is set too), `null` for `oauth`/`user_secret`. 409 on duplicate name/slug. |
| GET | `/admin/connectors/:id/usage` | → `ConnectorUsageResponse` | Admin. `connectedUsers` (stored connections) and `bots` with access other than `off`: `{botId, name, ownerId, ownerName, access}` — nothing else about the bot (U-04). For confirming a delete or a change of address/auth mode. |
| GET | `/admin/connectors/:id` | → `AdminConnectorResponse` | Admin |
| PATCH | `/admin/connectors/:id` | `UpdateConnectorRequest` → `AdminConnectorResponse` | Admin. `headers`/`command.env` replace the whole set; omitted secrets are kept. Changing url/transport/auth/command/enabled closes sessions; changing url or auth mode deletes everyone's connections. |
| DELETE | `/admin/connectors/:id` | → `OkResponse` | Admin. Deletes tools, connections, bot access and the tools' rules; events stay. |
| POST | `/admin/connectors/:id/sync` | → `SyncConnectorResponse` (`added`, `changed`, `removed`) | Admin. `oauth`/`user_secret`: uses the admin's own connection (409 if not connected). 502 `provider_error` if the server cannot be reached. |
| GET | `/admin/connectors/:id/tools` | → `ConnectorToolsResponse` | Admin. Each tool has `changedSinceReview` (reviewed once, then changed by the server) and `previousDescription` (the description at the last review, null if never reviewed). |
| PATCH | `/admin/connectors/:id/tools/:toolId` | `ReviewConnectorToolRequest` → `ConnectorToolResponse` | Admin |
| GET | `/connectors` | → `ConnectorsResponse` | Anyone: every connector with **your** status |
| GET | `/connectors/:id` | → `ConnectorResponse` | Anyone (your status) |
| POST | `/connectors/:id/connect` | `ConnectRequest` (`secret` for `user_secret`) → `ConnectResponse` | Anyone. `oauth`: `authorizationUrl` to open; otherwise connected right away. 400 with a Swedish message when the key is refused or the server offers no dynamic registration and no client id is set. |
| DELETE | `/connectors/:id/connection` | → `ConnectorResponse` | Anyone, own connection only |
| GET | `/connectors/oauth/callback` | `?code&state` (or `error`) → 302 to `CONNECTOR_RETURN_URL` | The browser, from the provider |
| GET | `/bots/:id/connectors` | → `BotConnectorsResponse` | Owner: every connector with access, your status and the tools with the bot's rules |
| PUT | `/bots/:id/connectors/:connectorId` | `UpdateBotConnectorRequest` (`{access}`) → `BotConnectorResponse` | Owner |
| GET | `/bots/:id/tools` | → `BotToolsResponse` | Owner. Now also `connectors` (same grouping as above); `tools` still lists the built-in tools. `BotTool` gained `connectorId`, `connectorName`, `reviewed`, `title` (server's title or null) and `offered` (the model gets the tool right now: enabled, not blocked or forbidden, and for connector tools the connector is on, the tool listed, the owner connected and the access covers it — under `read` only reviewed read tools). `description` is the server's text; only the model sees `[Connector name] ` in front of it. |

Other additive fields: `Approval.connectorId`/`connectorName`/`title` (the card names the
connector; the summary shows the arguments), `ToolCall.connectorId`/`connectorName`/`errorCode`, `Bot.connectorsNeedingAuth` (and
`attention` includes it). Events (`ConnectorActivityEventTypeSchema`, accepted by
`ActivityEvent.type`): `connector.created|updated|deleted|synced|sync_failed|tool_changed|tool_reviewed`,
`connection.connected|disconnected|needs_auth`, `bot.connector_access`. They hold ids, the
connector's slug and counts — never secrets.

Environment: `OAUTH_REDIRECT_URI`, `CONNECTOR_RETURN_URL` (a URL or a path relative to `WEB_ORIGIN`; default `/kopplingar`),
`CONNECTOR_COMMANDS_ENABLED` (default false), `MCP_TOOL_TIMEOUT_MS` (60000),
`MCP_CONNECT_TIMEOUT_MS` (15000), `MCP_SESSION_IDLE_MS` (300000), `MCP_RESULT_MAX_CHARS` (20000).

### Adding a remote MCP server with OAuth (admin)

1. Find the server's MCP endpoint (e.g. `https://mcp.example.com/mcp`).
2. If the server does **not** offer dynamic client registration, create an OAuth app at the
   provider with redirect URL `${WEB_ORIGIN}/api/connectors/oauth/callback` (or your
   `OAUTH_REDIRECT_URI`) and note the client id and secret. If it does, skip this.
3. `POST /admin/connectors` with `{"name": "Gmail", "kind": "remote", "url": "https://…/mcp",
   "auth": {"mode": "oauth", "oauth": {"scope": "…", "clientId": "…", "clientSecret": "…"}}}`
   (leave out `oauth.clientId`/`clientSecret` for dynamic registration; `scope` is optional).
4. Connect your own account: `POST /connectors/:id/connect`, open `authorizationUrl`, sign in;
   you land on `CONNECTOR_RETURN_URL?connector=<id>&connection=connected`. The first connection
   lists the tools; `POST /admin/connectors/:id/sync` does it again at any time.
5. Review every tool: `PATCH /admin/connectors/:id/tools/:toolId` with `toolClass` and
   `categories` (map anything that moves money, changes security settings or trades securities
   to that category — it is then never executed). Unreviewed tools always ask.
6. Each person connects their own account the same way and gives their bots access with
   `PUT /bots/:id/connectors/:connectorId` (`read` or `read_write`).

## Model providers

`ModelProvider.streamTurn()` streams one model turn. `openai-compatible` calls
`POST {baseUrl}/chat/completions` with `stream: true`, tools and
`stream_options.include_usage`; it assembles fragmented tool-call arguments and several tool
calls per turn, estimates tokens (≈4 chars/token) and sets `costEstimated` when usage is
missing, and maps HTTP errors and cut streams to Swedish messages. `mock` is the built-in
"Demo (utan nyckel)": echo-style Swedish replies plus triggers — `kom ihåg …`, `glöm …`,
`hämta <url>`, `mejla <adress> …`, `skriv fil <namn> …`, `radera fil <namn>`, `läs fil <namn>`,
`lista filer`, `vad är klockan`, and `använd <verktyg> {json}` (also `anropa`): calls any tool
in the request's tool list — e.g. a connector tool, by its model-facing name `<slug>__<tool>` or
by the tool's own name when only one connector has it — with the JSON object as arguments
(none → `{}`), through the gateway as usual (rules, approval cards). An unknown tool gets a
Swedish reply listing the tools the bot has; invalid JSON or a non-object a readable reply.
After the result: "Klart, <verktyg> svarade: …".

## Commands

```
pnpm --filter hub dev          # watch mode on :4000
pnpm --filter hub db:migrate
pnpm --filter hub db:seed
pnpm --filter hub test         # Vitest against redaktionen_test (wiped and migrated each run)
pnpm --filter hub typecheck
pnpm --filter hub db:generate  # new migration after editing src/db/schema.ts
```
