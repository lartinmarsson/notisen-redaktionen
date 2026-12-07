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

### Signing in (milestone 7)

`/logga-in` (`components/sign-in.tsx`) works signed out and asks the public `GET /auth/config` how:
in `google` mode one card with a "Logga in med Google" link to the hub's `loginUrl` plus
`?returnTo=<path>` (a full-page navigation: the hub answers with a redirect to Google and later back
to the path, with the session cookie set); in `dev` mode the person picker. Unauthenticated app routes
go to `/logga-in?returnTo=<path>` (`lib/return-to.ts` keeps it to a path inside the app). The hub's
refusal page (unknown person, deactivated, …) links to `/logga-in`. A socket closed with 4401 (the
session ended, for example because an admin deactivated the person) loads `/logga-in?…&orsak=session`
as a full page, so every cached query is dropped and nothing reconnects; the page says that the
session ended. Logga ut is in the account menu.

## Structure

- `src/app` — routes: `/logga-in`, `/` (opens the primary bot), `/bot/[id]` (own bot → chat;
  colleague's bot → public profile), `/vantar` (Väntar på dig), `/automationer` (everything that
  runs on its own, for all own bots), `/webblasare` (the browser's live view; `?inloggning=<id>`
  opens it taken over with that login request beside it), `/kopplingar` (Appar) and
  `/kopplingar/[id]` (one app),
  `/fraga/[id]` (one question or hand-over from a bot to another bot), `/anslagstavla` and
  `/anslagstavla/[id]` (the board), `/grupp/[id]` (a group chat). `/bot/[id]?flik=<oversikt|automatik|
  kunskap|installningar|aktivitet>[&uppdrag=<runId>]` opens the bot's panel on that tab (and, for
  Aktivitet, that run); the old names (detaljer, verktyg, minne, rutiner, triggers, forslag,
  samarbete, logg) still lead to the tab that now holds them. The parameters are removed from the
  URL. `?installningar=<allmant|om-dig|notiser|valv|admin|kopplingar|utkorg>` on any page opens that
  settings section (sections a person may not see fall back to Allmänt).
- `src/lib/api.ts` — typed client for every hub route; errors become `ApiError` with the hub's
  Swedish message.
- `src/lib/queries.ts` — the data layer: TanStack Query hooks and cache keys for all server state.
- `src/lib/realtime.ts` + `realtime-cache.ts` — one WebSocket, backoff 1 s → 30 s, every query
  refetched after a reconnect; each event is written into the same query cache the UI reads.
- `src/components` — `shell/` (layout, banners), `sidebar/`, `chat/` (transcript, approval card,
  composer), `details/` (the bot's panel: Översikt, Automatik, Kunskap, Inställningar; Aktivitet from
  the bot's "…" menu), `automations/` (the shared list, week view and detail), `browser/`,
  `settings/`, `dialogs/`, `approvals/`, `ui/` (primitives on Radix).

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

**Connectors (milestone 2).** `components/connectors/` is Appar. `/kopplingar` lists one row per
app (`lib/apps.ts` groups connectors by `appId`; a connector is one account slot): search, your
apps first, a plus on apps you have no account in (sign-in starts at once; a key of your own is
asked for on the app's page). `/kopplingar/[id]` is the app's page (any slot's id leads there):
your accounts, each with a name of your own (`accountLabel`), Koppla om / Koppla från and what each
of your bots may use; "Anslut ett annat konto" fills a free slot, or an admin adds one
(`POST /admin/connectors/:id/duplicate`). Shared apps (no sign-in, or the admin's key) have no
accounts, only the bots. The hub sends people back to `/kopplingar?connector=&connection=&reason=`,
which is shown once and removed from the URL. `settings/connectors-admin.tsx`, `connector-form.tsx`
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
no plus, no accounts and no Koppla från. In the connector form the header prefix is Standard (`null`), Inget prefix
(`""`) or Eget prefix.

**Proactivity (milestone 4).** `components/proactive/` (now shown through Automatik and Automationer,
see below; the forms and histories are the same). Rutiner: plain text → `POST /bots/:id/routines/parse` → an editable proposal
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
(`automation-messages.tsx`); outside data is marked "Innehåll utifrån". Model tiers: Inställningar → Modell och nivåer has a
model and a fallback per tier, a lock (tier or model) and the self-check mode, each with a sentence
of explanation; the composer has Auto/Lätt/Standard/Tung per message; under each final answer
`run-info.tsx` shows tier and model and expands to why, fallback and self-check; a superseded draft
is collapsed as "Utkast som rättades". The bell in the sidebar (`sidebar/notification-bell.tsx`) lists
notifications with links (approval → Väntar på dig, suggestion/routine/run → the bot's tab, connector
→ Appar, brief → the main bot) and marks read; Inställningar → Notiser och brief has working
hours, kinds (approvals and errors locked on), per-bot overrides, the brief on/off and time, and
"Kör brief nu". New lists follow the same race rules: `proactive-queries.ts` merges by `updatedAt`,
keeps deleted ids as tombstones, never moves a history row or a brief backwards, and keeps read
marks made here when an older list arrives.

**Automationer and the bot's panel (milestone 4, restructured).** Routines, webhooks, board watches
(tavelbevakning), the scan (genomsökning) and the morning brief are one list
(`automations/automation-list.tsx` over `lib/automations.ts`): on `/automationer` for all own bots
and in the bot's Automatik tab for one. Grouped by Tid (next run), Rytm or Bot (remembered per
person and place), filtered (Alla/Aktiva/Pausade) and searched; what needs attention (failed last
run, paused after failures, budget) is on top with the reason and the fix. A row has the next run at
the right edge, quick actions over it on hover and the rest in "…" (always visible on touch). The
detail sheet has the next runs, history (a run link opens Aktivitet on it), edit, pause and delete.
On wide screens `/automationer` also has a week view: one pill per automation per day and part of
the day, with the span and count of repeats, the bot's colour, a quiet mark when one bot has two
things at the same minute, a legend and today marked. New bots get the next palette colour none of
the person's bots has. The panel's Översikt is the profile, status, next runs, cost and waiting
suggestions; Kunskap is memory; Inställningar has groups (Modell och nivåer, Verktyg och appar,
Webbläsare, Samarbete, Notiser, Budget). Suggestions are answered in Väntar på dig, which groups
cards in Behöver ditt beslut, Att åtgärda and Förslag, collapses three or more of one kind from one
bot, and keeps the rest of a scan's suggestions under "Övriga förslag". Times are 24-hour with a
colon everywhere the app formats them.

**Browser, live view and vault (milestone 5, step A).** Inställningar → Webbläsare in the bot's panel
(`browser/bot-browser-section.tsx`): off by default, owner only, one sentence on what it means, the
link to the live view, Tillåtna sajter (on an allowed site the bot clicks and types without asking;
remove with "…") and the browser tools' rules; when the hub has no browser its reason is shown
instead. Admin has Spärrade domäner. Browser approval cards (`browser/browser-approval.tsx`, in the
thread and in Väntar på dig) show the screenshot, the element or exact text or key, and the site;
"Tillåt alltid på <sajt>" is explained on the card; a vault fill shows the login's title and user,
says the bot never sees the password, and has no Tillåt alltid. "Logga in åt mig"
(`browser/login-request-card.tsx`) shows bot, site, reason and expiry, opens the live view taken
over, and has Klar and Avbryt; the notification leads to the card in the thread. The live view
(`browser/live-view.tsx`) is the WebSocket `/api/browser/live` (the same rewrite as `/api/ws`):
frames on a canvas scaled to the width, address, state, who holds the browser and the queue, Ta över
/ Lämna tillbaka, address field (`goto`), back, and the hub's errors. While taken over the mouse goes
as mouse messages in the frame's CSS pixels (a tap is a click), named keys as `key`, and everything
typed as `text` through a hidden field that is emptied on every input (so å, ä, accents, IME and
paste work) and sent after 120 ms; on a phone a text field sends text. Nothing typed is stored,
logged or put in the query cache. Leaving the page closes the socket, which hands back. Valv
(Inställningar → Valv, `settings/vault-section.tsx`): the provider with a notice for the development
vault, logins (add, edit, delete; the password field is write-only, never prefilled and emptied when
sent), per login which bots may use it and "Fråga varje gång" (on by default), and the usage log.

**Skills, files and code (milestone 5, steps B and C).** One term per concept: a skill is a
*färdighet*. Kunskap starts with Färdigheter (`skills/skills-section.tsx`): one row each (name,
description, uses and last use, on/off), sectioned by Egen grupp with "Utan grupp" last. The side
sheet (`skills/skill-sheet.tsx`, state in `skill-store.ts`, mounted once in the shell) shows a skill
(steps, requirements, the tools it always asks for, versions with restore, Kör with an optional input)
and edits it (`skill-editor.tsx`: ordered lists, and the askTools picked from the bot's own tools with
the sentence that a skill can only make the bot ask more, never less). "Spara som färdighet" in the
answer's "…" menu and on a run in Aktivitet opens the editor on the hub's draft
(`POST /runs/:id/skill-draft`). A `propose_skill` card shows the proposal itself and has no Tillåt
alltid; in a run that has read outside content it carries that warning. Run info and Aktivitet name
the skill and version; a `skill` reason card explains why it asks every time. Routines, webhooks and
board watches choose a skill (`SkillSelect`), shown on the row. Egen grupp (`ui/group-field.tsx`) is
set from a row's "…", the detail sheet and the create forms; the list is `GET /automations`; the
routine editor previews the schedule with `POST /bots/:id/routines/preview`.

Files: the composer's paperclip (DMs only, never in groups) and drag and drop upload to
`bifogat/<stamp>/` in the workspace with progress, the size limit in the button's label and the
hub's error words; the message carries the files. `files/file-chips.tsx` shows a message's files as
chips with an inline viewer: images, PDF (in a frame; the hub sends a sandbox CSP) and text as plain
text in a `pre` (never HTML); other files download. `/arbetsyta` (account menu → Arbetsyta,
`files/workspace-page.tsx`) browses the workspace with open, download and upload (replace asks first);
nothing is deleted or renamed there. `run_code` (`chat/code-run.tsx`, the one mapping of the
structured result `ToolCall.code` when present) shows the code collapsed, the outcome in words
(time-out and memory limit from `errorCode`, otherwise the hub's error text as plain text, or "Koden
kördes."), and output, value and written files once the hub sends them. Tool rules are one compact
row per tool (name, Läs/Skriv, the rule limited to `allowedRules`, on/off, the description behind
the info mark); the address-guard card for `web_fetch` and `browser_open` shows the full address.

**Self-improvement (milestone 6).** One term per concept: *Viktigt* (an important task), *oberoende
granskning* (the independent review, L-02), *granskad*, *anmärkning*, *veckoreflektion* (L-04),
*förbättringsförslag* (short *förslag*), *önskat verktyg*, *instruktioner*, *historik*. Viktigt is a
toggle in the composer for the next message (`chat/composer.tsx`; an icon only on a phone) and a
checkbox on routines and skills; `ImportantMark` marks the message, the run and the rows. The
review line under a reviewed answer and in Aktivitet (`review/review-parts.tsx`) says the outcome in a
few words and opens to the remarks, the reviewer and how independent it was. Inställningar → Allmänt
has Granskning (`settings/review-settings.tsx`; the admin's default under Admin). The weekly
reflection is a group under the bot's Inställningar (`improvement/reflection-settings.tsx`: on/off,
day and time, Kör nu, the history with each reflection's förslag and their cards). Förslag are
answered in Väntar på dig (`improvement/improvement-card.tsx`: Godta, Ändra, Senare, Avfärda, and
Ångra after Godta; Ändra reuses the routine and skill editors in a proposal mode); decided cards stay
until the page is left. Översikt has one row for förslag waiting (scan suggestions included), Mätetal
(`improvement/metrics.tsx`: three numbers for 7 days, a sheet with 7/30/90 days and the weeks) and the
instructions' Historik with Återställ (`improvement/instruction-history.tsx`). Admins see önskade
verktyg (`settings/tool-wishes-admin.tsx`) and Avancerat on each model (maker, prompt caching, cached
price). A card closed by a new message is quiet and has "Ta upp igen". On a phone, the live view
focuses its hidden field (bringing up the keyboard) when the page reports focus in a text field after
a tap, and lets go when it does not. Since the hub's step E: the mark comes from `Message.important`
(also in a group, whose composer has Viktigt), the hub's own rows about the review and the
self-check (`Message.systemKind`) are not shown in the thread (what they say is on the answer's review
line and run info), and förslag of one reflection that share the outside-content mark say it once,
above the first of them.

**Slack (milestone 6 step B).** One term per concept: *Slack-app* (one per bot), *Slack-samtal* (a
conversation the bot took part in; the app shows the hub's copy, read only), *Slack-id* (a person's
member id), *Slack-kanal* (a delivery target, by its id). Inställningar → Slack
(`slack/slack-settings.tsx`): the status in a few words in the summary (Ansluten · arbetsyta, Av,
Avstängd, Ansluter …, Fel: …), the steps for creating the app collapsed, the two tokens in password
fields (emptied after sending, never shown again), and when connected the workspace, the bot's Slack
name, whether people are matched by e-mail, the last event, on/off, Byt nycklar and Koppla från (asked
first). The conversations are in Aktivitet, behind a Uppdrag | Slack-samtal switch shown once the bot
has a Slack app (`slack/slack-threads.tsx`): they are history, like the runs, and the panel keeps its
four tabs. Opening one sets `?slack=<id>` on the bot's page, and the main area shows it
(`slack/slack-conversation.tsx`) with the DM's transcript read only: the owner's words as "Du i
Slack", colleagues, their bots and unknown people by name and kind, the bot's answers with run info,
tool rows and cards; who took part comes from the hub (`SlackThread.participants`, shown in the header and
on each row; on a phone it gets its own line under the header instead of being cut off). `slack_thread.updated`
and `slack_message.created` keep both live. Unread: each row has the hub's `unreadCount`, and the Slack-samtal
switch the bot's total from `GET /me/slack/unread`, kept live by `slack_unread.updated` (M7 step B); an open conversation is marked read (`POST /slack/threads/:id/read`), again when a message
arrives while it is open. There is no Slack badge in the sidebar. Väntar på dig has the colleague's request
(`slack/slack-request-card.tsx`, Låt boten svara / Neka) under Behöver ditt beslut, and an approval
from Slack gets "Från Slack · #kanal" with a link to the conversation, from the card's own `slack`
(cards from before M7 step A2 have none: only a conversation already in memory is used, nothing is
fetched). A colleague's request that is no longer waiting says so ("Avbruten – ägaren är avstängd" when
the owner was deactivated). The DM's header points there instead of
treating the Slack task as the DM's. Delivery: a routine's Leverans offers "I en Slack-kanal" with the
channel id once the bot has Slack; webhooks and board watches take an optional channel in the create
form and in their details (`slack/slack-channel-fact.tsx`); a failed post is shown in words in the
history. Runs from Slack say "Slack · #kanal" in Aktivitet and run info. Ditt Slack-id is under
Allmänt and admins set a colleague's in that person's row under Personer (`slack/slack-identity.tsx`,
from `AdminUser.slackMemberId`).

Inställningar → Personer (admins, `settings/people-admin.tsx`, milestone 7): everyone from
`GET /admin/users` – name, e-mail, Admin, last sign-in, Google linked or not, bot count – active people
by name and the avstängda dimmed under their own heading last. Lägg till person (name, e-mail, role);
a row opens to edit name, role, e-mail (with the note that a new address unlinks Google) and Slack-id, and to
Stäng av / Återaktivera behind a dialog that says what happens. Your own row cannot change role or be
switched off; the hub's 409 codes (M7 step B: `user_email_taken`, `user_self_deactivate`, `user_self_demote`,
`user_last_admin`) get their own Swedish lines, and a taken e-mail is shown on the e-mail field.
Händelser (`settings/account-events.tsx`) lists refused sign-ins (reason and e-mail) and changes to
people, filtered by the hub (`/admin/events?types=…`); "Visa alla inloggningar" switches to the whole
account group (`group=account`: ordinary sign-ins and sign-outs too). A row says "Slack kopplat"
when the person has a Slack-id. Deactivated people are left out of GET /users and /bots/colleagues by
the hub, so every picker (ask access, mentions) skips them; history keeps their names. Live (M7 step B):
`user.changed` updates Personer for admins (and the signed-in person's own name and role), and
`colleagues.changed` refetches GET /users and /bots/colleagues, so pickers follow without a reload.
Signing out marks the window first, so the hub closing its socket (4401) does not read as "Din session
har avslutats".

Tool loading (M7 step B, `details/tools-tab.tsx`): under Verktyg och appar, "Hur verktygen laddas" sets
`Bot.toolLoading` (Automatiskt / Alla verktyg / Vid behov (sökning)) with two plain lines; for Automatiskt
it says what is in effect from `GET /bots/:id/tools` → `toolLoading` ("Just nu: vid behov – 42 verktyg från
kopplingar"), and the group's summary reads "Verktyg laddas vid behov (sökning)" when the effective mode is
search. Shown once the bot has a connector, at the top of the tab (above the tool list, compact). A
`search_tools` call is one quiet line in the thread ("Sökte bland verktygen: ”…” · 3 träffar"), expandable
to the tools found (`ToolCall.search.hits`, M7 step C), an unreviewed hit marked "ej granskat, frågar dig
först". `tool_not_loaded` and `tool_search_off` have their own lines, and a run with
`toolLoading: "search"` says "· verktyg via sökning" in its run info and in Aktivitet.

Mail and file triggers (M7 step C, R-08; `proactive/connector-trigger-parts.tsx`, `settings/trigger-sources-admin.tsx`):
"Nytt mejl" and "Ny fil" sit beside webhook and board triggers under Starta vid händelse and in
Automationer (kinds `mail`/`file` from the trigger's own copy). The form picks a connector from
`GET /bots/:id/connector-trigger-sources` (none: says an admin must set up a source first, and gives admins
a button to Inställningar → Kopplingar), then name, task, filter (mail: sender, subject, any words,
folder/label; file: name pattern, words, folder), how often (15 min to once a day) and batch/each with a
one-line explanation, Slack channel, skill and group. The contract has no "has attachment" or file-type
filter, so neither is shown. The detail shows Bevakar från (`watchingSince`), last check with its
outcome, next check, a needs-sign-in hint, the pause reason in Swedish (`connectorPauseText`: three
failures with the last error, or not pollable with the hub's `pauseNote`), Kör nu (polls; hidden while
paused, the hub's 409), Ändra (PATCH; connector and kind fixed), the events (items as plain data, skipped
with reason, Visa uppdraget) and a quiet "Visa kontroller" with the poll log (counts and error codes only).
A watch that paused by itself is also an item in Väntar på dig (`trigger_paused`, Återuppta). The thread row
(`kind: "connector_trigger"`) is a card with "Innehåll utifrån" and the items (title, sender, time, an
http(s) link only); the row carries the trigger, not the event, so the card takes the event created
closest to the row (by title in each-mode). Admins set the source per connector and kind under Kopplingar
→ Källa för triggers: the tool (warned when it is not reviewed as a read tool), arguments as JSON with the
placeholders explained inline, the JSON paths, Spara/Ta bort, and Testa (five items as a table, the counts,
or the hub's Swedish error).

Team management and substitutes (M8 step A, U-07/U-08/G-04; `lib/team-queries.ts`, `settings/bots-admin.tsx`,
`settings/person-bots.tsx`, `settings/substitutes-section.tsx`). In Personer an opened person shows their bots
(`GET /admin/users/:id/bots`, archived included) with Pausa/Återuppta and Arkivera/Återställ (unarchiving over
the cap offers "Tillåt ändå", `overrideCap`), and "Flytta bots…": pick bots (or all) and an active receiver; the
dialog says what follows the bot (thread, its own memory, skills, routines, triggers, thread files copied, model
and rules) and what does not (the old owner's personal notes, vault logins, browser sign-ins), and that open
cards and questions close, the bot leaves the old owner's groups and uses the receiver's own apps from now on.
409 `bot_name_taken` shows `error.nameConflicts` as editable names (sent as `renames`), `bot_limit_reached`
offers "Tillåt ändå"; done lists renames and copied/skipped files. Switching off someone with bots is followed by
"Vill du flytta eller arkivera hens bots?" (Flytta bots… / Arkivera alla / Inte nu). Both dialogs live in the
section, since a person moves between the active and Avstängda lists. Botar (admins) is `GET /admin/bots` with
name, owner (Avstängd marked), status, model, last activity, 30-day cost, paused/blocked reason, filters (name,
owner, status, Visa: aktiva/arkiverade/pausade/ägaren avstängd) and "Visa fler" (cursor); never a link into a
chat. Ersättare (everyone): your substitutes (all bots or one, always or between two Stockholm days, "Gäller
nu"/"Gäller inte nu"/"Perioden är slut", Ändra, Ta bort), who you stand in for, and the cards you decided as a
substitute (`GET /substitutes/approvals?status=decided`). A card you may decide as a substitute is in Väntar på
dig marked "som ersättare för X" (`InboxItem.substituteFor`), never grouped under your bots, without "Tillåt
alltid" and without links to the bot; it does not load the bot's tools or run (not yours to read). A card decided
by a substitute says "Tillåten en gång av Y (ersättare)" (`decidedByName`, `decidedAsSubstitute`). Realtime:
`bot.transferred` drops the bot from the old owner's sidebar (an open chat says "Boten har flyttats…" and goes
home) and refetches the new owner's; `admin_bot.updated` updates the admin lists; `substitute.updated|deleted`
and `substitute_approval.updated` keep Ersättare and the inbox current. The thread's system line ("Boten
flyttades från …") is an ordinary system message. Labels: notification kind `bot_transferred`, tool error
`ask_bot_transferred` (an exchange closed by a move shows the hub's message), and the team activity types.

## Tests

```bash
pnpm test:e2e                 # from the repo root or apps/web
E2E_SKIP_BUILD=1 pnpm test:e2e   # reuse the last build
SHOTS_DIR=/tmp/shots pnpm --filter web exec playwright test zz-screenshots   # design screenshots
```

Only PostgreSQL must be running. The run starts its own hub on `:4100` against a freshly created
database `redaktionen_e2e` (`e2e/start-hub.sh`) and a production build of the app on
`http://localhost:3100` (`e2e/start-web.sh`), so a dev setup on 3000/4000 is not touched.
`E2E_PORT_BASE` (default 4100) and `E2E_DB` (default `redaktionen_e2e`) move a whole run, so two can run side
by side: hub = base, app = base − 1000, fake Slack = base + 10, fake OpenID = base + 20, fake site = base + 90
(`e2e/env.ts`; the start scripts use the same formula). Pick a base whose app port (base − 1000) is not another
run's hub: with the default run on 4100, 6100 is safe and 5100 is not. `E2E_DIST_DIR` (default `.next-e2e`)
moves the app's build.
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
Test 43 covers Automationer and the bot's Automatik tab (`e2e/automation-helpers.ts` creates
routines, webhooks and board watches over the API). Tests 44–47 cover milestone 5 with the demo
model's browser commands ("öppna <url>", "läs sidan", "klicka på e12", `skriv "text" i e12`,
"logga in åt mig: <varför>", "fyll i inloggningen"); `e2e/browser-helpers.ts` reads the refs from
the outline the demo model quotes. They need a site the hub's browser may reach: `e2e/fake-site.ts`
serves one on `http://localhost:4190` (links, a contact form, a login page; it records what was
posted) and the e2e hub runs with `BROWSER_EXECUTABLE_PATH` (the local Chromium, `PW_CHROMIUM_PATH`
or `/opt/pw-browsers/chromium`) and `BROWSER_TEST_ALLOW_ORIGINS=http://localhost:4190`. The live-view
tests record the frames the page sends on the socket to check that typed text goes as `text`.
Tests 48–50 cover steps B and C: skills (demo model "använd färdigheten <namn>", "föreslå färdighet
<namn>: a; b krav: x fråga först: t"), files and code ("kör kod: <js>", "dela fil <sökväg>"; the e2e
hub runs with `CODE_TIMEOUT_MS=3000` and `WORKSPACE_MAX_TOTAL_BYTES=26214400`) and the tool rules.
Tests 51–53 cover milestone 6 with the demo model and the seeded demo reviewer (a message containing
"anmärkning" gets two remarks and a corrected answer; a reflection leaves four förslag: a routine, a
skill, an instruction change and the missing tool "Kalender"). `e2e/m6-helpers.ts` raises the bot cap
once (the suite makes many bots), runs a reflection over the API and opens a bot's förslag group in
Väntar på dig. Test 53 also checks the phone keyboard in the live view: it lays the fake site's page
out at the hub's size in a second context to find the text field to tap.
Test 54 covers Slack against the hub's fake Slack (`apps/hub/src/slack/fake`), which
`e2e/start-hub.sh` starts on `:4110` and points the hub at (`SLACK_API_BASE`); `e2e/slack-helpers.ts`
creates apps, people and channels there, posts as people (`<@U…>` mentions) and presses buttons.
Test 55 covers the step E follow-ups (Viktigt in a group, the hidden review rows, the shared
outside-content note, Ångra at once after Godta).
Test 56 covers Personer in dev mode (add, edit, refusals, deactivating a person who is signed in in
another browser with a task waiting, and reactivating). Test 57 covers Google sign-in against the
hub's fake OpenID provider (`apps/hub/src/auth/fake`), which `e2e/start-hub.sh` starts on `:4120`:
`setHubMode("google")` in `e2e/hub-control.ts` writes `.e2e-hub-mode` and restarts the hub with
`AUTH_MODE=google` against it (same database), `nextGoogleIdentity` says who signs in next, and the
file switches back to dev mode at the end. The e2e hub runs with `LOGIN_RATE_LIMIT_PER_MIN=1000`, since
every test browser signs in from 127.0.0.1.
Test 58 covers M7 step B's live people updates (two admin windows and a colleague's picker), the e-mail
409 on its field, the hub-filtered Händelser, and what deactivating closes: a question to the person's bot
(`ask_bot_owner_inactive`) and a colleague's Slack question waiting for them. Test 59 covers tool loading
with the fake MCP server's 30 extra tools (`startFakeMcp({ extraTools: 30 })`), which puts the bot over the
hub's threshold, and the fake model calling `search_tools` and then the tool it found.
`zz-screenshots-m6` renders the milestone 6 screens from number 100, `zz-screenshots-m6b` the Slack
round from 120, `zz-screenshots-m7` sign-in and Personer from 140, `zz-screenshots-m7b` step A2 from 160,
`zz-screenshots-m7c` step B from 170.
Test 60 covers M7 step C against the e2e fake MCP's `list_mail` (`startFakeMcp({triggerTools: true})`, the hub
README's worked example): the no-source message, the admin's source with a failing and a working Testa, the
owner's form, the hub's baseline poll, Kör nu firing one new invoice into the thread, the poll log, pause and
resume, three failures (paused, in Väntar på dig, resumed there) and a removed source (not pollable).
`zz-screenshots-m7d` renders step C from 180.
Test 61 covers M8 step A: moving a bot with a name clash renamed (the old owner's open chat goes home, the new
owner's sidebar gains it with the system line), the admin's Botar list (filters, an owner switched off with the
offer to move, pause, archive), a substitute allowing a card once without "Tillåt alltid" (and the hub's 403
`substitute_owner_only`), and a substitute period that is over. `zz-screenshots-m8a` renders step A from 200.
Playwright 1.63.0; set `PW_CHROMIUM_PATH` if the browser is not found.
