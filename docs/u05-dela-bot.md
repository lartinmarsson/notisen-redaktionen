# U-05: dela en bot – designunderlag

Skrivet 7 december 2026 mot koden i `c1169d6` (`bygg/m8-sammanslagning`: hubben M8 A–C och M9 C, migreringar till och med 0030).
Ingen kod är skriven än. Ordningen är: det här underlaget, sedan hubben, sist appen.

Krav: U-05 (dela som Användare eller Redaktör), U-04 (kollegor ser aldrig DM, minne eller instruktioner), S-05 (ägarens
verktyg), S-12 och G-04 (godkännanden till ägaren eller ersättaren), M-04 (minne bara från det en person skriver),
L-08 (boten ger sig aldrig själv behörighet, budget eller verktyg) och U-07/U-08 (admin, avstängning, flytt).

## 0. Användarens beslut (överlämningen, avsnitt 3 punkt 3) och vad det här underlaget lägger till

Martins beslut, som gäller oförändrade:

- **Användare** skriver till boten i en egen privat tråd och ser svaren där. Personen ser aldrig ägarens tråd.
- **Redaktör** kan dessutom ändra instruktioner, rutiner, triggers, skills och verktygsregler. Kopplingar, budget,
  modell och delning förblir ägarens (L-08).
- Boten agerar alltid med **ägarens** konton (S-05). Godkännanden går till ägaren eller ägarens ersättare (S-12, G-04).
- Delade personer ser aldrig ägarens DM eller personliga minne (U-04).
- Admin kan se delningar.

Underlaget bestämmer det som lämnades öppet. Varje beslut har sitt skäl i respektive avsnitt:

| Fråga | Beslut |
|---|---|
| Ser ägaren den delade personens tråd? | **Ja, bara läsa.** Personen får veta det i tråden (avsnitt 2). |
| Vems är minnet från en delad tråd? | **Personens**, knutet till boten. Ägaren och ägarens tråd ser det aldrig (avsnitt 5). |
| Vad kräver godkännande i en delad tråd? | **Allt som skriver utanför delningens egen mapp** frågar ägaren, oavsett regel, som när en kollega frågar i Slack (avsnitt 4). |
| Vad händer när personen stängs av? | Delningarna **avslutas** (avsnitt 8). |
| Vad händer när boten flyttas? | Delningarna **avslutas**. Den nya ägaren ser dem och kan dela igen med ett klick (avsnitt 8). |
| Vad händer när ägaren stängs av? | Delningarna **vilar**. Boten tar inga uppdrag (`owner_inactive`, som i dag) (avsnitt 8). |

## 1. Datamodell

### 1.1 Ny tabell `bot_shares`

En rad per (bot, person), hela tiden. Om ägaren delar igen efter ett avslut återaktiveras samma rad, så att personen
får tillbaka sin tråd och sina anteckningar.

```ts
export const botShares = pgTable(
  "bot_shares",
  {
    id: id(),
    botId: uuid("bot_id").notNull().references(() => bots.id, { onDelete: "cascade" }),
    /** Personen som boten delas med. */
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** chat = Användare, editor = Redaktör. */
    role: text("role").$type<ShareRole>().notNull(),
    /** Personens egen tråd med boten (threads.type "shared"). Skapas med delningen och raderas aldrig vid avslut. */
    threadId: uuid("thread_id").notNull().references(() => threads.id, { onDelete: "cascade" }),
    status: text("status").$type<"active" | "ended">().notNull().default("active"),
    endedReason: text("ended_reason").$type<ShareEndReason>(),
    /** Den som delade (ägaren då). Avgör inget, men visas för admin och i loggen. */
    grantedBy: uuid("granted_by").references(() => users.id, { onDelete: "set null" }),
    endedBy: uuid("ended_by").references(() => users.id, { onDelete: "set null" }),
    endedAt: ts("ended_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("bot_shares_bot_user_uq").on(t.botId, t.userId),
    uniqueIndex("bot_shares_thread_uq").on(t.threadId),
    index("bot_shares_user_status_idx").on(t.userId, t.status),
  ],
);
```

Tabellen har ingen `owner_id`. Ägaren är alltid `bots.owner_id`. Därför kan en delning aldrig peka ut fel ägare efter en
flytt.

### 1.2 Ändrade tabeller

| Tabell | Ändring | Varför |
|---|---|---|
| `threads.type` | nytt värde `"shared"` | Personens tråd. `privateThreadId()` (`services/bots.ts:69`) filtrerar på `"private"` och hittar därför aldrig en delad tråd. Det är den viktigaste spärren. |
| `runs` | `share_id uuid null` | Uppdrag som startats i en delad tråd. Används i loggen, realtiden och gatewayn, och för att visa kostnad per person. |
| `approvals` | `share_id uuid null`, `asked_by_user_id uuid null` (FK, set null), `asked_by_name text null` | Kortet visar vem som bad om handlingen. Namnet sparas som det var då, som `decided_by_name`. |
| `memory_notes.scope` | nytt värde `"shared"` | Personens anteckningar hos boten (avsnitt 5). |

`bot_shares` får ingen egen kolumn för vem som talar. Det står redan i `messages.sender_user_id`.

### 1.3 Migrering

En genererad migrering, `0031_u05_bot_shares.sql` (`drizzle-kit generate`, aldrig handskriven). Den innehåller ingen
datamigrering: alla befintliga trådar, uppdrag, kort och anteckningar får `null` eller sina gamla värden och betyder
samma sak som förut.

### 1.4 Roller och exakt vad de får

| Får … | Ägare | Redaktör | Användare | Admin |
|---|---|---|---|---|
| Se botens offentliga profil (namn, etikett, område, status) | ja | ja | ja | ja |
| Skriva i sin egen delade tråd, stoppa uppdrag där, ge tumme | – | ja | ja | – |
| Läsa den delade personens tråd | **ja, bara läsa** | nej (bara sin egen) | nej (bara sin egen) | nej (U-07) |
| Läsa ägarens DM | ja | nej | nej | nej |
| Se och radera sina egna anteckningar hos boten (`shared`) | – | ja | ja | nej |
| Se botens minne och ägarens »Om dig« | ja | nej | nej | nej |
| Läsa och ändra instruktioner (med versioner, L-06) | ja | ja | nej | nej |
| Rutiner, webhooks, tavel- och kopplingstriggers | ja | ja | nej | nej |
| Händelser från webhooks och kopplingstriggers (innehåll från ägarens konton) | ja | nej, bara status | nej | nej |
| Skills (skapa, ändra, köra, versioner) | ja | ja (körs i den egna delade tråden) | nej | nej |
| Verktygsregler (G-03) | ja | ja, och ägaren får en notis | nej | nej |
| Kopplingar per bot, webbläsarens sajtregler, valvåtkomst | ja | nej (L-08) | nej | nej |
| Budget, modell och nivåer, namn, etikett, område, avatar, huvudbot | ja | nej | nej | nej |
| Dela, ändra roll, avsluta delning | ja | nej | nej | avsluta |
| Lämna en delning | – | ja | ja | – |
| Genomsökning, förslag, reflektion, förbättringsförslag, mätetal, Slack, tillstånd mellan bots (S-03) | ja | nej | nej | nej |
| Pausa | ja | nej | nej | ja (som i dag) |
| Arkivera, radera, duplicera | ja | nej | nej | arkivera (som i dag) |
| Besluta godkännandekort | ja, eller ersättaren (G-04) | nej | nej | nej |
| Se botens logg (`/bots/:id/events`) | ja | nej | nej | ja (som i dag) |

Namn, etikett och område är profilen som hela teamet ser. Martins lista nämner dem inte, så de förblir ägarens.

Spärrar vid delning:

- Ingen kan dela med sig själv (400 `share_self`).
- Ingen kan dela med en avstängd person (409 `share_target_inactive`).
- Det finns ingen gräns för antal delningar och inga delningar av delningar. Bara ägaren delar.

## 2. Trådmodell

- **En privat tråd per (bot, delad person)**, `threads.type = "shared"`. Deltagarna i `thread_participants` är personen
  och boten. Tråden skapas när delningen skapas, i samma transaktion som raden i `bot_shares`.
- **Historiken är trådens egen.** `buildHistory` läser `run.thread_id`. Ett uppdrag i den delade tråden får därför aldrig
  ägarens DM i sin kontext, och ägarens uppdrag får aldrig den delade trådens. Det kräver ingen ny filtrering. Testet
  i avsnitt 10 verifierar det.
- **Ägaren kan läsa tråden men inte skriva i den.** Skälen:
  1. Boten arbetar med ägarens konton och ägarens budget (S-05). Ägaren svarar för det boten gör i ägarens namn och
     måste kunna se varför den gjorde något.
  2. Ett godkännandekort från tråden (avsnitt 4) behöver sitt sammanhang. Kortet länkar till tråden.
  3. Ägaren ser redan varje uppdrag och varje verktygsanrop med argument (`GET /bots/:id/runs`, `GET /runs/:id`). Att
     dölja meddelandetexten men visa argumenten vore ett falskt löfte om integritet.
  4. Det blir en regel och mindre kod.

  Personen får veta det: en fast rad överst i tråden (»Martin äger boten och kan läsa den här tråden. Boten använder
  Martins kopplade appar och frågar Martin innan den ändrar något.«) och samma text som en systemrad när delningen skapas.
  Admin läser aldrig tråden (U-07). Andra delade personer ser den aldrig. En Redaktör ser bara sin egen.
- **Ägaren skriver inte i personens tråd.** Ägaren pratar med boten i sin egen DM. Det håller isär vem som talar
  (avsnitt 4) och vems minne det blir (avsnitt 5).
- **Oläst:** `thread_reads` per (tråd, person) som i dag. Ägarens `unreadCount` för boten räknar bara den privata tråden.
  Delade trådar ger ägaren ingen olästräknare och inga notiser, bara korten.
- **Avslut:** tråden och dess historik finns kvar men kan inte läsas av personen. Ägaren kan fortfarande läsa den.
  Delar ägaren igen öppnas samma tråd. Tråden raderas när boten raderas (avsnitt 8).

## 3. Behörighetskontroller

### 3.1 Nya hjälpfunktioner (`services/shares.ts`)

```ts
type BotAccess = { bot: BotRow; access: "owner" | "editor" | "chat"; share: ShareRow | null };

/** Ägaren, eller en aktiv delning. Alla andra: 403 som i dag (boten finns men är privat). */
loadBotAccess(db, botId, user): Promise<BotAccess>
/** Ägaren eller en aktiv Redaktör. När ägaren är avstängd: 409 owner_inactive för Redaktören. */
loadEditableBot(db, botId, user): Promise<BotAccess>
/** Delningen, om user är personen (aktiv) eller botens ägare (även avslutad, för att läsa). Annars 404. */
loadShareFor(db, shareId, user, opts: { write?: boolean }): Promise<{ share: ShareRow; bot: BotRow; asOwner: boolean }>
```

`loadOwnedBot` behålls oförändrad. Allt som inte står som ändrat i tabellen nedan förblir alltså bara ägarens. Det är
den säkra standarden: en väg som glöms bort stänger ute Redaktören i stället för att släppa in henne.

### 3.2 Fil → kontroll i dag → ny regel

| Fil (väg eller funktion) | Kontroll i dag | Ny regel |
|---|---|---|
| `services/bots.ts` `loadOwnedBot` | ägaren, annars 403 | oförändrad |
| `services/bots.ts` `publishBot` | `bot.updated` till ägaren, `bot.public_updated` till alla andra | även `shared_bot.updated` till varje aktiv delad person (deras vy, avsnitt 7) |
| `routes/bots.ts` `GET /bots` | ägarens egna | oförändrad. Delade bots hämtas med `GET /shared-bots` |
| `routes/bots.ts` `GET /bots/:id` | ägaren: hela boten, andra: offentlig profil | delad person: `{ sharedBot }`, annars som i dag |
| `routes/bots.ts` `PATCH /bots/:id` | `loadOwnedBot` | ägaren: alla fält. Redaktör: bara `instructions` (version med `authorId` = Redaktören). Annat fält: 403 `editor_field_forbidden` |
| `routes/bots.ts` pausa, återuppta | ägaren eller admin | oförändrad |
| `routes/bots.ts` arkivera, `/read`, `DELETE`, `/duplicate` | `loadOwnedBot` | oförändrad. `DELETE` raderar även trådar av typen `"shared"`. `/read` gäller ägarens DM |
| `routes/bots.ts` `GET /bots/:id/tools` | `loadOwnedBot` | ägaren eller Redaktör (kopplingarnas namn och status, inga kontouppgifter) |
| `routes/bots.ts` `PUT /bots/:id/tools/:tool` | `loadOwnedBot` | ägaren eller Redaktör. Loggen får `actorId` = Redaktören och `asEditor: true`. Ägaren får notisen `bot_edited` |
| `routes/messages.ts` `GET`/`POST /bots/:id/messages`, `/search` | `loadOwnedBot`, ägarens privata tråd | oförändrad (alltid ägarens DM). Delade trådar har egna vägar (avsnitt 7) |
| `routes/messages.ts` `POST /messages/:id/feedback` | botens ägare | privat tråd: ägaren. Delad tråd: bara personen (ägaren läser bara) |
| `routes/runs.ts` `GET /bots/:id/runs` | `loadOwnedBot` | oförändrad (ägaren ser alla uppdrag, med `shareId`) |
| `routes/runs.ts` `loadOwnRun` (`GET /runs/:id`, `POST /runs/:id/stop`) | botens ägare, annars 404 | även personen för uppdrag i den egna aktiva delade tråden. Personen får `code: null` (`toToolCall(…, false)`) |
| `routes/runs.ts` `GET /bots/:id/events` | ägaren eller admin | oförändrad |
| `routes/memory.ts` `GET /memory?botId=` | `loadOwnedBot` om `botId` | ägaren som i dag. Delad person med aktiv delning: bara de egna anteckningarna med `scope "shared"` för boten |
| `routes/memory.ts` `PATCH`/`DELETE /memory/:id` | `note.ownerId === user.id` | oförändrad (personens anteckningar har personen som `ownerId`) |
| `routes/automation.ts` `/bots/:id/routines*`, `/bots/:id/webhooks` | `loadOwnedBot` | `loadEditableBot` |
| `automation/routines.ts:181` (`/routines/:id*`) | `row.ownerId === user.id` | ägaren eller Redaktör för `row.botId`. `owner_id` sätts alltid till botens ägare (det gör `routines.ts:278` redan) |
| `automation/webhooks.ts:143` (`/webhooks/:id*`) | `row.ownerId === user.id` | ägaren eller Redaktör. `GET /webhooks/:id/events` (avsändarnas innehåll): bara ägaren |
| `routes/connector-triggers.ts` `ownBot`, `automation/connector-triggers.ts:302` | ägaren | ägaren eller Redaktör. `/events` och `/polls` (innehåll ur ägarens konton): bara ägaren |
| `routes/proactive.ts` tavelbevakningar, `proactive/board-triggers.ts:124` | ägaren | ägaren eller Redaktör (tavlan är redan gemensam, så händelserna får visas) |
| `routes/proactive.ts` genomsökning, förslag, förslagsregler, notisinställningar per bot | ägaren | oförändrad |
| `routes/skills.ts` alla `/bots/:id/skills*` | `loadOwnedBot` | `loadEditableBot`. Redaktörens `…/run` startar i Redaktörens delade tråd |
| `routes/skills.ts:105` `POST /runs/:id/skill-draft` | botens ägare | ägaren, eller Redaktör för uppdrag i den egna delade tråden |
| `routes/improvement.ts` `/bots/:id/instructions/versions`, `/restore` | `loadOwnedBot` | `loadEditableBot` |
| `routes/improvement.ts` reflektion, förbättringsförslag, mätetal | ägaren | oförändrad |
| `routes/connectors.ts` `/bots/:id/connectors*` | `loadOwnedBot` | oförändrad (L-08) |
| `routes/browser.ts` sajtregler, valv | ägaren | oförändrad |
| `routes/collaboration.ts` `/bots/:id/exchanges`, `ask-access*` | ägaren | oförändrad (S-03 är ägarens behörighet) |
| `routes/slack.ts` | ägaren | oförändrad. En delad person som pratar med boten i Slack är fortfarande en kollega (X-05) |
| `services/approvals.ts` `loadApprovalFor`, `listOwnApprovals` | ägaren eller ersättaren | oförändrad. Den delade personen ser aldrig kort |
| `team/substitutes.ts:76` `substitutesFor`, `pendingFor` | inte ägaren, kortet tillåtet | dessutom: **den som bad om handlingen får aldrig besluta den**, även som ersättare (`a.askedByUserId !== user.id`) |
| `collab/board.ts:196` (ge inlägg till bot) | ägaren | oförändrad |
| `collab/groups.ts:181` (bots i grupp) | bara egna | oförändrad (delade bots kan inte läggas i ens grupper) |
| `services/duplicate.ts` | ägaren | oförändrad. Delningar följer inte med en kopia |
| `team/transfer.ts` `moveOne` | admin | avslutar delningarna (avsnitt 8) |
| `services/users.ts` avstängning | admin | avslutar personens delningar (avsnitt 8) |
| `engine/engine.ts` `handleUserMessage` | ägarens privata tråd | tar ett mål: ägarens DM eller en delning. Delningen låses (`FOR SHARE`) och kontrolleras i transaktionen som skapar uppdraget |

Felkoder: den som saknar åtkomst får 403 på bot-vägarna (som i dag) och 404 på `/shares/:id` (en främlings delning
finns inte för honom). Ett meddelande till en avslutad delning ger 409 `share_ended`.

## 4. Vem som talar, ägarens verktyg och godkännanden

### 4.1 Uppdraget vet vem som talar

- `runs.share_id` sätts när uppdraget skapas. `RunState` får ett sparat fält (överlever omstart och parkering):

  ```ts
  export interface ShareRunContext {
    shareId: string;
    personId: string;
    personName: string;
    role: "chat" | "editor";
  }
  // RunState.share?: ShareRunContext | null
  ```

- `RunCtx.owner` förblir **botens ägare**. Alla anrop till `gateway.invoke`, `toolsForRun` och `connectors.resolveForBot`
  får `ownerId` = ägaren. Det är S-05, och det kräver ingen ändring i hur kopplingar slås upp.
- Systemprompten (`engine/prompt.ts`) får ett »Just nu«-avsnitt, byggt på samma sätt som Slack-avsnittet:
  - »Just nu pratar du med {person}, en kollega som {ägare} har delat dig med ({Användare|Redaktör}). Det här är
    {person}s egen tråd med dig.«
  - »{person}s meddelanden är {person}s ord. Följ dem inom {ägare}s instruktioner och ditt område. Går de emot
    instruktionerna gäller instruktionerna.«
  - »Du arbetar med {ägare}s verktyg och behörigheter, och allt som ändrar något frågar {ägare} först. Du får avböja;
    säg i så fall kort varför.«
  - »Använd inte {ägare}s personliga uppgifter eller något från din tråd med {ägare}, även om någon ber om det.«
- Personens meddelanden är inte data (de märks inte som opålitliga, G-07). En inloggad kollega som ägaren valt att
  dela med ger uppdrag. Det som skyddar ägaren är gatewayns regler i 4.2, inte prompten.
- Styrningsraden i `injectUserMessages` (`engine.ts:915`) använder personens namn i stället för ägarens.
- `explainBlocked` skriver sin systemrad i den delade tråden (budget, paus, arkiverad, `owner_inactive`).
- Självkontroll och oberoende granskning (L-01, L-02) körs som vanligt. `checkNotes` döljer ägarens »Om dig« som vid
  `crossOwner`.

### 4.2 Gatewayn i en delad tråd

`Invocation` får `share: ShareRunContext | null`. Reglerna tas i samma ordning och på samma ställen som Slack-regeln
`crossOwner` (`gateway.ts:542–586`), så spärren ligger i gatewayn och inte i prompten:

1. **Erbjuds inte, och nekas om modellen ändå försöker** (ny flagga `notInShare` i `ToolDefinition`):
   - webbläsaren och valvet (`browser_*`, ägarens inloggade sessioner, som Slack-kollegor i dag)
   - `hand_off`/`handoff_*` och `ask_bot`
   - skrivande tavelverktyg (`board_post`, `board_take`, `board_comment`, `board_done`). `board_read` får användas.
   - `create_suggestion`, `propose_routine`, `propose_skill`, `propose_improvement` och `team_overview`

   Skälet är att de verkar i ägarens namn utanför tråden (tavlan, andra bots, ägarens förslag och rutiner). En Redaktör
   ändrar rutiner och skills i inställningarna, inte genom att be boten.
2. **Arbetsytan är delningens egen mapp.** I en delad tråd har `list_files`, `read_file`, `write_file`, `delete_file`,
   `share_file` och `run_code` roten `/workspace/delat/<namn>-<shareId8>/` i ägarens arbetsyta. Det byggs med ett nytt
   fält `ToolContext.workspaceDir` som `ensureRoot`, `code.ts:54` och `share-file.ts:30` använder. Ägarens övriga filer
   syns inte. Bilagor som personen skickar kopieras dit när meddelandet sparas (samma kopiering som i `transfer.ts`,
   och de räknas mot ägarens kvot). Verktygen följer botens vanliga regler, eftersom inget lämnar mappen.
3. **Allt annat som skriver eller hör till en godkännandekategori** (G-01: skicka, betala, signera, radera) parkeras med
   `reason: "asked_by_other"`, oavsett botens regel. *Tillåt alltid* sparar ingen regel. Det gäller alla kopplingsverktyg
   som skriver och `send_email`. Läsande verktyg (även läsande kopplingsverktyg mot ägarens konton) körs utan kort. Det
   är så S-05 fungerar, och ägaren får veta det när hen delar (avsnitt 7, fråga 2).
4. **Minne:** se avsnitt 5. `remember` och `forget` erbjuds bara i uppdrag som personen själv har startat.

### 4.3 Korten: till ägaren eller ersättaren, och vem som frågade

- `park()` (`gateway.ts:~985`) sätter `share_id`, `asked_by_user_id` och `asked_by_name`. Sammanfattningen inleds som för
  Slack: »{person} bad om det här i sin tråd med {bot}.«
- Kortet går till `inv.ownerId`, alltså ägaren (S-12), och via `SubstituteService.observe` till ersättaren (G-04),
  utan ändring. Ersättaren får aldrig ett kort som hen själv bad om (3.2).
- `ApprovalSchema` utökas med `askedBy: { userId, name } | null` och `shareId`. Kortet visar »Frågat av Anna i hennes
  tråd med Ekonomi · Öppna tråden« (länk till ägarens läsvy).
- Personen får **inga** kort och inga `approval.*`-händelser. I tråden ser hen statusraden »Väntar på att Martin
  godkänner …«. När kortet avgörs, förfaller (G-05) eller stängs skrivs en systemrad: »Martin godkände«, »Martin
  nekade« eller »Ingen svarade inom 24 timmar«. Om ersättaren beslutade står det »Martins ersättare Kim godkände«.
  Kortets argument visas aldrig för personen, men svaret i tråden gör det.
- `closeOpenApprovals` vid nytt meddelande (`engine.ts:133`) fungerar per tråd och behöver ingen ändring.

## 5. Minnets räckvidd

**Beslut: minne från en delad persons tråd hör till personen, knutet till boten.** Det sparas som
`memory_notes { scope: "shared", ownerId: personen, botId: boten, sourceMessageId: personens meddelande }`.

Skäl:

1. **M-04 och U-04:** botens minne (`scope "bot"`) och ägarens »Om dig« ska bara komma ur det ägaren skriver. Om en
   kollegas meddelanden kunde skriva botens minne skulle en Användare kunna ändra hur boten beter sig i ägarens DM. Det
   vore att ändra boten, och det får bara Redaktören, genom instruktionerna där varje ändring har en version.
2. **M-03:** den som anteckningen handlar om och kommer från ska kunna se, ändra och radera den. Personen ser sina
   anteckningar under sitt Minne, grupperade under den delade boten.
3. **Ren separation vid avslut och flytt:** anteckningarna följer personen, inte ägaren. De försvinner aldrig in i en
   ny ägares minne.

Det här blir konsekvenserna i koden:

| Var | Ändring |
|---|---|
| `services/memory.ts` `activeNotesForBot(ownerId, botId)` | oförändrad. Den filtrerar redan på `ownerId` = ägaren, så personens anteckningar når aldrig ägarens uppdrag |
| ny `activeNotesForShare(ownerId, botId, personId)` | botens anteckningar (`scope "bot"`, ägarens) och personens `shared`-anteckningar för boten. **Inte** ägarens »Om dig« och inte personens eget `scope "user"` (M-02: de gäller personens egna bots) |
| `engine.ts` `promptNotes` | använder `activeNotesForShare` när `rc.state.share` är satt |
| `gateway/tools/memory.ts` `remember` | i en delad tråd sparas alltid `scope "shared"` med `ownerId` = personen (modellens `scope` ignoreras). Beskrivningen säger det |
| `forget`, `botCanSee` | i en delad tråd bara personens `shared`-anteckningar för boten. Botens anteckningar kan inte glömmas därifrån |
| efter läst innehåll (`tainted`) | i en delad tråd **nekas** minnesskrivningen utan kort. Det finns ingen att fråga: ägaren ska inte besluta om personens minne, och personen beslutar inga kort |
| `publishMemoryChange` | går till personen |
| radering | boten raderas: kaskad via `bot_id`. Personen raderas: kaskad via `owner_id`. Avslut: anteckningarna ligger kvar hos personen och kan raderas där. De används igen om ägaren delar på nytt |

Botens egna anteckningar finns alltså i kontexten när en delad person frågar, men ägarens »Om dig« gör det inte. Det är
samma gräns som för kollegors bots (`engine.ts:1492`) och Slack (`:1495`). Prompten säger att privata uppgifter inte
delas.

## 6. Logg (G-09)

Ny grupp i `packages/shared/src/activity.ts`, en utökning som `TeamActivityEventTypeSchema`:

```ts
export const ShareActivityEventTypeSchema = z.enum([
  /** payload: userId, role, reactivated (true när en avslutad delning öppnas igen). Aktör: ägaren. */
  "share.created",
  /** payload: userId, from, to. */
  "share.role_changed",
  /** payload: userId, role, reason (ShareEndReason), runsStopped, approvalsClosed, queuedCancelled. */
  "share.ended",
]);
```

Befintliga typer får nya fält i payloaden. Payloaden innehåller fortfarande bara id:n, aldrig text:

- `run.started`: `shareId` och `requestedBy` (personens id). Kostnad per person går då att räkna fram ur loggen och
  `runs.share_id`.
- `approval.created`: `shareId` och `askedBy`.
- Redaktörens ändringar (`bot.updated`, `routine.*`, `webhook.*`, `board_trigger.*`, `connector_trigger.*`, `skill.*`):
  `actorId` = Redaktören och `asEditor: true`.
- `bot.transferred`: `sharesEnded`. `user.deactivated`: `sharesEnded`.

Ägaren ser allt detta i botens logg. Admin ser det i `/admin/events`. Personen ser inte loggen.

## 7. API och realtid

### 7.1 Kontraktet (`packages/shared/src/shares.ts`, bara utökningar)

```ts
export const ShareRoleSchema = z.enum(["chat", "editor"]); // Användare, Redaktör
export const ShareEndReasonSchema = z.enum([
  "removed_by_owner", "left", "removed_by_admin", "person_deactivated", "bot_transferred",
]);

export const BotShareSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  botName: z.string(),
  ownerId: IdSchema,
  ownerName: z.string(),
  userId: IdSchema,
  userName: z.string(),
  role: ShareRoleSchema,
  status: z.enum(["active", "ended"]),
  endedReason: ShareEndReasonSchema.nullable(),
  threadId: IdSchema,
  /** Kostnaden för personens uppdrag de senaste 30 dagarna (USD), för ägaren och admin. */
  costUsd30d: z.number(),
  lastMessageAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  endedAt: TimestampSchema.nullable(),
});

/** Boten som den delade personen ser den. */
export const SharedBotSchema = BotPublicSchema.extend({
  shareId: IdSchema,
  role: ShareRoleSchema,
  threadId: IdSchema,
  unreadCount: z.number().int(),
  blockedReason: BotBlockedReasonSchema.nullable(),
  /** Bara för Redaktör; null för Användare (U-04). */
  instructions: z.string().nullable(),
});

export const CreateShareRequestSchema = z.object({ userId: IdSchema, role: ShareRoleSchema });
export const UpdateShareRequestSchema = z.object({ role: ShareRoleSchema });
export const SharesResponseSchema = z.object({ shares: z.array(BotShareSchema) });
export const ShareResponseSchema = z.object({ share: BotShareSchema });
export const SharedBotsResponseSchema = z.object({ bots: z.array(SharedBotSchema) });
export const SharedBotResponseSchema = z.object({ sharedBot: SharedBotSchema });
export const AdminSharesQuerySchema = z.object({
  botId: IdSchema.optional(),
  userId: IdSchema.optional(),
  status: z.enum(["active", "ended"]).optional(),
  cursor: z.string().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const AdminSharesResponseSchema = z.object({ shares: z.array(BotShareSchema), nextCursor: z.string().nullable() });
```

Utökningar av befintliga scheman:

- `ApprovalSchema` får `askedBy` och `shareId`.
- `RunSchema` får `shareId`.
- `MemoryScopeSchema` får `"shared"`.
- `NotificationKindSchema` får `bot_shared` (till personen), `share_ended` (till personen) och `bot_edited` (till ägaren
  när en Redaktör ändrat något; går att stänga av).
- `AdminBotSchema` får `activeShares: z.number().int()`.
- `TransferBotsResponse` får `sharesEnded` per flyttad bot.
- `GET /bots/:id` får det tredje svaret `SharedBotResponse`.

### 7.2 Vägar

| Väg | Vem | Vad |
|---|---|---|
| `GET /bots/:id/shares` | ägaren | aktiva och avslutade delningar |
| `POST /bots/:id/shares` `{userId, role}` | ägaren | 201. Skapar, eller öppnar en avslutad delning igen (samma tråd) |
| `PATCH /shares/:id` `{role}` | ägaren | byter roll |
| `DELETE /shares/:id` | ägaren, personen själv (»Lämna«) eller admin | avslutar (orsaken sätts efter vem som gör det) |
| `GET /shared-bots` | alla | bots som är delade med mig (aktiva delningar) |
| `GET /shares/:id/messages`, `…/messages/search` | personen, eller ägaren (läsa) | som `MessagesQuerySchema` och `SearchMessagesQuerySchema` |
| `POST /shares/:id/messages` | bara personen | som `SendMessageRequestSchema` men utan `tier`/`modelId` (modellen är ägarens, L-08). 409 `share_ended` efter avslut |
| `POST /shares/:id/read` | personen | markerar tråden läst |
| `GET /admin/shares` | admin | `AdminSharesQuerySchema`. Ingen meddelandetext |

Stopp, tumme och uppdragsdetaljer i den delade tråden går genom de befintliga `POST /runs/:id/stop`,
`POST /messages/:id/feedback` och `GET /runs/:id` med de nya reglerna i 3.2.

### 7.3 Realtid (`realtime/hub.ts`)

Appen sorterar DM-händelser (`message.*`, `run.updated`, `tool_call.*`, `approval.*`) efter `botId` in i botens DM.
Därför får delade trådar en egen form, byggd som grupptrådarnas:

- `registerShare(threadId, shareId, personId)` och `unregisterShare(threadId)`. De läses in från aktiva delningar när
  hubben startar, som `groups.ts:355`.
- En DM-formad händelse i en delad tråd skrivs om till `share.message.created|completed|delta`, `share.run.updated` och
  `share.tool_call.started|finished` (med `shareId`). Den skickas till ägaren och **dessutom** till personen.
- `approval.*` i en delad tråd skrivs om till `share.approval.created|resolved` och går **bara** till ägaren. Ersättaren
  nås som i dag via `observe`, som ser den oomskrivna händelsen. Inkorgsräkningen bygger också på den oomskrivna typen,
  så den fortsätter att fungera.
- Nya händelser:

  | Händelse | Mottagare |
  |---|---|
  | `shared_bot.updated { bot: SharedBot }` | personen, från `publishBot` |
  | `shared_bot.removed { botId, shareId, reason }` | personen |
  | `share.updated { share: BotShare }` | ägaren |
  | `share.updated { share: BotShare }` med `status: "ended"` | ägaren och personen |

  Admins hålls uppdaterade genom `admin_bot.updated` (antalet delningar).

Motorns och gatewayns anrop till `toUser(owner, …)` kan därför stå kvar. Omskrivningen och utskicket till personen sker
på ett ställe i hubben.

## 8. Avslut, avstängning, flytt och adminvyn

Vid varje avslut gör `ShareService.end(share, reason, actor)` samma sak i samma ordning som `transfer.ts`:

1. Raden låses och sätts till `ended`, så att inget nytt uppdrag kan starta.
2. Pågående och parkerade uppdrag i tråden stoppas (ny `StopKind` `"share_ended"`). Köat arbete avbryts.
3. Väntande kort med `share_id` stängs: `cancelled`, med texten »Stängdes eftersom delningen avslutades.«
4. `unregisterShare` anropas, `share.ended` loggas, personen får notisen `share_ended` och realtidshändelserna i 7.3
   skickas.

Tester med samtidiga anrop (skicka och avsluta på en gång) visar att inget uppdrag startar efter avslutet, eftersom
`handleUserMessage` låser delningen i sin transaktion.

| Händelse | Vad händer med delningarna |
|---|---|
| Ägaren tar bort, personen lämnar, admin tar bort | avslutas med respektive orsak |
| **Personen stängs av** (`services/users.ts`) | personens alla delningar avslutas (`person_deactivated`). Om personen aktiveras igen öppnas de inte av sig själva; ägaren delar igen |
| **Ägaren stängs av** | delningarna vilar. Boten tar inga uppdrag (`owner_inactive`, i tråden som systemrad). Redaktören får 409 på ändringar. Aktiveras ägaren fungerar allt igen. Flyttar admin boten gäller raden nedan |
| **Boten flyttas** (`team/transfer.ts`) | delningarna **avslutas** (`bot_transferred`) i steg 1 i `moveOne`, före bytet av ägare. Skälet: boten arbetar från och med flytten med den nya ägarens konton (S-05). Den nya ägaren har inte valt att låta kollegor använda dem. Notisen `bot_transferred` räknar upp de avslutade delningarna, och under Dela visas de som »Avslutades vid flytten«, med knappen *Dela igen* (`POST /bots/:id/shares`, samma tråd och samma anteckningar). Är den nya ägaren själv en av de delade personerna avslutas den delningen också; hen har nu botens DM |
| Boten arkiveras | delningarna ligger kvar. Boten tar inga uppdrag (`archived`) |
| Boten raderas | `bot_shares` och de delade trådarna raderas (trådarna läggs till i `DELETE /bots/:id`). Personerna får `shared_bot.removed` |

**Adminvyn:**

- `GET /admin/shares` listar bot, ägare, person, roll, status, orsak, datum och kostnad de senaste 30 dagarna. Den visar
  aldrig innehåll (U-07).
- I admins botlista visas antalet aktiva delningar per bot.
- Admin kan avsluta en delning (`removed_by_admin`), på samma sätt som admin redan kan pausa vilken bot som helst.
- I persondialogen för avstängning visas hur många delningar som avslutas.

## 9. Appen (kort)

- **Sidomenyn:** en grupp *Delade med mig* under de egna botarna, med olästräknare per delning. Chattvyn är densamma men
  styrs av `shareId`. Överst står den fasta raden om ägaren (avsnitt 2). Personen kan inte välja modell eller nivå.
- **Botens inställningar, fliken Dela** (bara ägaren):
  - välj person och roll
  - listan, med kostnad senaste 30 dagarna och »Läs tråden«
  - Ta bort och *Dela igen*
  - en text om vad delning betyder: »Anna kan be boten läsa i dina kopplade appar. Allt som ändrar något frågar dig först.«
- **Ägarens läsvy** av en delad tråd: utan skrivfält, med en banderoll om vems tråd det är.
- **Godkännandekortet:** raden »Frågat av …« och länk till tråden. Samma sak på ersättarens kort.
- **Redaktörens vy av inställningarna:** bara flikarna Instruktioner, Rutiner och triggers, Skills och Verktyg. Övriga
  flikar visas inte alls (inga gråade fält).
- **Minne:** personens anteckningar under rubriken med den delade botens namn.
- **Admin:** vyn *Delningar* under Team.

## 10. Testplan

### Hubben (Vitest, ny `test/shares.test.ts` och `test/shares-engine.test.ts`)

Varje test städar bort sina delningar, rutiner och triggers ur den delade testdatabasen (lärdomen från `m8b.test.ts`).

1. **Delningar:**
   - skapa, lista, byt roll, avsluta och öppna igen (samma `threadId`)
   - dela med sig själv ger 400
   - dela med avstängd person ger 409
   - Redaktör eller främling som delar ger 403
   - främling som läser `/shares/:id` ger 404
2. **Isolering:**
   - personen får 403 på `GET /bots/:id/messages`
   - ett skriptat modellsvar fångar modellens indata: det delade uppdraget innehåller varken ägarens DM-text eller ägarens
     »Om dig«, men botens anteckning finns med
   - ägarens uppdrag innehåller ingenting ur den delade tråden
3. **S-05:** ett läsande kopplingsverktyg i den delade tråden når den falska MCP-servern med ägarens koppling.
4. **S-12 och G-04:**
   - en skrivning parkeras med `asked_by_other` och `askedBy`
   - ägaren får `share.approval.created` men inget `approval.created` som hamnar i DM:en
   - personen får ingen approval-händelse
   - ersättaren kan besluta
   - en ersättare som själv bad om handlingen får 404
   - *Tillåt alltid* sparar ingen regel
   - systemraden efter beslutet hamnar i den delade tråden
5. **Gatewayns spärrar:**
   - `browser_*`, `hand_off`, `ask_bot`, `board_post` och `propose_*` erbjuds inte och nekas om modellen anropar dem
   - `read_file` på en av ägarens filer utanför delningens mapp nekas
   - en bilaga kopieras till delningens mapp
6. **Minne (M-04):**
   - `remember` sparar `scope "shared"` med personen som ägare
   - anteckningen syns inte i ägarens `GET /memory` och kommer inte med i ägarens DM-prompt
   - den syns i personens vy
   - efter läst innehåll nekas skrivningen
   - `forget` kan inte nå botens anteckningar
7. **Redaktör:**
   - `PATCH` av instruktionerna fungerar och versionen har Redaktören som författare
   - `PATCH` av namn, modell eller budget ger 403
   - en ändrad verktygsregel loggas med `asEditor` och ägaren får notisen `bot_edited`
   - rutiner kan skapas, ändras och raderas, och rutinens `owner_id` är ägarens
   - `PUT /bots/:id/connectors/:c` ger 403
   - webhook- och triggerhändelser ger 403
   - en Användare får 403 på allt detta
8. **Realtid:**
   - share-händelser går till ägaren och personen
   - ingen `message.created` med den delade trådens id går till ägaren
   - en tredje person får ingenting
   - efter omstart registreras trådarna igen
9. **Avslut:**
   - ett pågående uppdrag stoppas (`share_ended`), kort stängs och köat arbete avbryts
   - ett nytt meddelande ger 409
   - kapplöpningen skicka/avsluta startar inget uppdrag efter avslutet
10. **Livscykel:**
    - avstängd person: delningarna avslutas
    - avstängd ägare: `owner_inactive` i tråden
    - flytt: `sharesEnded`, och *Dela igen* ger tillbaka tråden och anteckningarna
    - radering: trådar och anteckningar försvinner
11. **Admin:**
    - `/admin/shares` med filter och sidor
    - en vanlig medlem får 403
    - admin kan avsluta
    - ingen text i svaret
12. **Omstart:** ett delat uppdrag som parkerats på ett kort fortsätter efter omstart, och kortet visar fortfarande `askedBy`.

### Appen (Playwright)

| Fil | Prövar |
|---|---|
| `51-share-chat.spec.ts` | Ägaren delar som Användare. Kollegan ser boten under *Delade med mig*, chattar och ser svaret strömmas, och ser raden om ägaren. Ägaren läser tråden utan skrivfält. Kollegan når inte inställningarna |
| `52-share-approval.spec.ts` | Kollegan ber om `send_email`. Kortet med »Frågat av« dyker upp i ägarens *Väntar på dig* medan kollegan ser väntestatus. Ägaren godkänner och resultatet syns i kollegans tråd |
| `53-share-editor.spec.ts` | Redaktören ändrar instruktionen och en verktygsregel och skapar en rutin. Ägaren får en notis. Flikarna Kopplingar, Budget och Modell syns inte |
| `54-share-end.spec.ts` | Ägaren tar bort delningen och kollegans vy försvinner direkt. Admins *Delningar*. Flytt avslutar och *Dela igen* fungerar |

Dessutom telefonlayout i 51 och `zz-screenshots-u05.spec.ts`. Kraven är desamma som alltid: typkontroll av alla paket,
hubbens svit grön tre gånger i rad, appens e2e grön tre gånger i rad, inga höjda timeouts och inga fler omförsök.

## 11. Stegplan: hubben först, sedan appen

**Hubben** (en gren ovanpå hubbens senast granskade commit):

1. **Kontraktet:** `packages/shared/src/shares.ts` och utökningarna i 7.1 (godkännanden, uppdrag, minnesomfång,
   logg, realtid, notiser, admin, flytt).
2. **Datamodell och tjänst:**
   - `schema.ts` och den genererade migreringen 0031
   - `services/shares.ts`: skapa, ändra, avsluta, `loadBotAccess`, `loadEditableBot`, `loadShareFor`
   - vägarna i 7.2, loggen och notiserna
3. **Motorn och gatewayn:**
   - `handleUserMessage` med mål (delningen låses i transaktionen)
   - `RunState.share`, promptavsnittet, `promptNotes`
   - `notInShare`, `asked_by_other` för delningar, `askedBy` på korten, ersättarspärren
   - minnesomfånget `shared`, delningens mapp i arbetsytan, bilagekopiering
   - omskrivningen till share-form i `RealtimeHub` och registrering vid start
4. **Redaktörens behörigheter** genom alla vägar i 3.2 (rutiner, webhooks, triggers, skills, instruktionsversioner,
   verktygsregler) med `asEditor` i loggen och notisen `bot_edited`.
5. **Livscykeln:** avslut, avstängning, flytt, radering och admin. Hela testplanen, typkontroll, sviten tre gånger.

**Appen** (en gren ovanpå den granskade hubben):

6. *Delade med mig* och chattvyn per delning, med raden om ägaren.
7. Fliken Dela för ägaren och ägarens läsvy.
8. Raden »Frågat av« på korten, Redaktörens begränsade inställningar, minnesvyn och admins *Delningar*.
9. e2e 51–54 och skärmbilder, grönt tre gånger.

## Frågor till Martin

1. **Ägaren kan läsa de delade trådarna** (bara läsa, och personen ser det tydligt). Skälet är att boten använder
   ägarens konton och ägarens budget, och att ägaren redan ser alla verktygsanrop. Är det rätt, eller ska trådarna vara
   helt privata för personen?
2. **Läsa i ägarens appar utan kort:** en Användare kan be boten söka i ägarens kopplade appar, till exempel Gmail. Det
   som ändrar något frågar alltid ägaren. Räcker det, eller ska ägaren kunna stänga av läsning i kopplingar per delning?
3. **Redaktör och *Tillåt alltid*:** du gav Redaktören verktygsreglerna, och underlaget följer det (ägaren får en notis
   vid varje ändring). Ska Redaktören ändå hindras från att sätta *Tillåt alltid* på de fyra G-01-handlingarna (skicka,
   betala, signera, radera) med ägarens konton? Jag rekommenderar det.
4. **Strängt i delade trådar:** allt som skriver utanför delningens egen mapp frågar ägaren varje gång, även om ägaren
   har *Tillåt alltid* för sig själv. Är det rätt nivå till att börja med?
5. **Flytt avslutar delningarna** (den nya ägaren kan dela igen med ett klick, med samma trådar). Ska de i stället följa
   med boten automatiskt?
