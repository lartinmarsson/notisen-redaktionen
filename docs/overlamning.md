# Överlämning: läget i Redaktionen (6 december 2026)

Den här filen är skriven för att en ny session (eller en människa) ska kunna ta över arbetet direkt.
Läs först `CLAUDE.md` (arkitektur och regler), sedan den här filen. Projektspecen finns som text i
`docs/spec.txt` (ett förslag, inte ett kontrakt; krav-id:n som B-01, G-06 används i kod och commits).

Användaren skriver på svenska och vill ha svar på svenska.

## 1. Var koden finns

| Gren | Innehåll | Status |
|---|---|---|
| `main` (`1c98060` + dokument) | Milstolpe 1–7 inklusive steg B och C | **Granskat och testkört**: hubben 3 gröna körningar i rad, appens e2e 3 gröna i rad |
| `bygg/sjalvforbattring-m6` | Hubben: milstolpe 8 steg A, B, C och 9 steg C, ovanpå `main` | **Delvis granskat**, se nedan |
| `bygg/m8a-app` | Appen: skärmar för milstolpe 8 steg A, ovanpå hubben från `2776185` | **Ej granskat**, e2e inte körd |

Övriga `bygg/*`-grenar är gamla och redan sammanslagna i `main`. De kan raderas.

### Hubbgrenen `bygg/sjalvforbattring-m6`, commit för commit

- `2776185` **M8 steg A** (team): flytta en bot till en annan ägare, admins botlista, ersättare för
  godkännanden (G-04) med `decided_by_name`/`decided_as_substitute`. Migrering 0027.
  **Testkörd 593 × 3 grönt.**
- `89dce5a` **M8 steg B**: duplicera bot (B-14), instruktionsmall, budgetnotiser (varning och nådd,
  en gång per dag), områdesmatchning för tavlan (`collab/area-match.ts`). Migrering 0028.
  Testkörning: 2 av 3 körningar föll på var sitt fel:
  1. `proactive-board.test.ts:95`: testläcka mellan filer. `m8b.test.ts` lämnade en påslagen
     tavelbevakning (ordet "faktura") i den delade testdatabasen. Den startade när ett annat test
     anslog "Faktura …" och åt det testets skriptade modellsvar. Felet sitter i testet, inte i produkten.
  2. `team.test.ts:503`: när ägare och ersättare beslutar samtidigt fick ersättaren 404 i stället
     för 409, eftersom behörighetskollen krävde att kortet fortfarande väntade. **Ett riktigt, litet fel.**
- `6d3a351`, `cdc8da9` **(ögonblicksbilder, ej granskade)**: byggaren hade börjat på allt nedan
  men inte rapporterat:
  - Rättelser för de två felen ovan (`m8b.test.ts`, `team.test.ts`, `services/approvals.ts`,
    `team/substitutes.ts`). Ej verifierade.
  - **M8 steg C**: G-08-inloggningsmarkeringen sparas i databasen per profil och domän (förut
    bara i minnet), nya vägar `GET /browser/profile`, `POST /browser/profile/logout {domain}`,
    `POST /browser/profile/reset` (`browser/profile.ts`, migrering 0029). Kopplingstriggers som
    stoppas av budgeten ger `budget_reached`.
  - **M9 steg C**, loggrensning (G-09), se `apps/hub/README.md`, avsnittet "Milestone 9 step C":
    `ACTIVITY_RETENTION_MONTHS` (standard 12, 0 = spara allt), en gång per dygn, tabellerna
    `events`, `trigger_polls`, `vault_usage`, en sammanfattningsrad per körning. Databasen tillåter
    DELETE bara inne i jobbets transaktion (migrering 0030).

**Nästa steg för hubben:** typkontroll och hela sviten 3 gånger i rad på grenens topp. Rätta det
som faller. Kontrollera särskilt testläckor (påslagna triggers/rutiner/genomsökning med allmänna ord
eller områden som lämnas kvar i den delade testdatabasen) och att 409-rättelsen täcker båda ordningarna.

### Appgrenen `bygg/m8a-app`

- `0552f53`: grunden, hubben och `packages/shared` från `2776185`.
- `e1ce853` (ögonblicksbild, ej granskad):
  - e2e-miljön kan flyttas med `E2E_PORT_BASE` och `E2E_DB` (`apps/web/e2e/env.ts`), så att två sviter
    kan köras samtidigt.
  - Personer → flytta och arkivera en persons botar (`settings/person-bots.tsx`).
  - Admins botlista (`settings/bots-admin.tsx`).
  - Ersättare (`settings/substitutes-section.tsx`).
  - Händelsen `bot.transferred` i realtidscachen.
  - Skärmbildstest `zz-screenshots-m8a.spec.ts`.

  Byggaren väntade på första e2e-körningen när arbetet stoppades.

**Nästa steg för appen:** typkontroll, `next build`, e2e 3 gånger i rad. Därefter en ny appgren
ovanpå hubbens senaste granskade commit för M8 B/C-funktionerna (lista i avsnitt 3).

### Hur grenarna slås ihop

Hubben och appen byggs i separata grenar. När båda är gröna:
1. Skapa en appgren från hubbens granskade commit, med `apps/hub`, `packages/shared` och
   `pnpm-lock.yaml` därifrån.
2. Kör hubbens svit 3 gånger och appens e2e 3 gånger på den kombinationen.
3. Squash-merga till `main` med ett svenskt meddelande ("Milstolpe 8 steg A: …").

## 2. Arbetssätt som användaren gillar

- En arbetsledare (huvudsessionen) äger arkitektur, uppdelning, granskning, egna verifieringskörningar
  och git. Två byggagenter (en för hubben, en för appen) får avgränsade uppdrag på engelska och rapporterar.
- Byggreglerna:
  - inga commits från byggarna
  - absoluta sökvägar
  - kontraktet i `packages/shared` får bara utökas
  - genererade migreringar (`drizzle-kit generate`), aldrig handskrivna
  - typkontroll av alla paket
  - hubbens svit grön 3 gånger, appens e2e grön minst 3 gånger i rad
  - aldrig höjda timeouts eller fler omförsök för att få grönt
  - exakt rapport som listar luckor
- Användaren har sagt "Du väljer väg framåt och kör på": fråga bara vid riktiga vägval.
- Tänk UI/UX: "smarta lösningar för att gruppera rutiner och allt sånt. Logiskt smarta snygga stilrena".
- Ögonblicksbilder av pågående arbete committas och pushas på byggrenarna som
  "Pågående arbete på <gren>: … (ej granskat)". Aldrig sådana på `main`.

### Verifiering (Linux, WSL eller servern; kräver PostgreSQL 16)

```bash
pnpm -r --filter hub --filter @redaktionen/shared typecheck
cd apps/hub
for i in 1 2 3; do env -u DATABASE_URL TEST_DATABASE_URL=postgres://redaktionen:redaktionen@127.0.0.1:5432/redaktionen_test pnpm test; done
```

För appen: `pnpm typecheck`, `next build` och `pnpm test:e2e` (Playwright) 3 gånger.
Hela sviten tar ungefär 11 minuter per körning.

## 3. Att göra (i ordning)

1. **Verifiera och slå ihop M8 A–C och M9 C** (avsnitt 1).
2. **Appen för M8 B/C:**
   - duplicera bot
   - instruktionsmall i skapa-flödet
   - budgetnotiser
   - text för G-08-kortet
   - filter för bilaga och filtyp i kopplingstriggers
   - `inactiveReason`
   - `connectorTriggerEventId` på meddelanden
   - webbläsarens "Logga ut från sajt" och "Återställ webbläsaren"
3. **U-05: dela en bot.** Användaren har valt två roller:
   - **Användare** skriver till boten i en egen privat tråd och ser svaren där. Personen ser aldrig
     ägarens tråd.
   - **Redaktör** kan dessutom ändra instruktioner, rutiner, triggers, skills och verktygsregler.
     Kopplingar, budget, modell och delning förblir ägarens (L-08).
   - Boten agerar alltid med **ägarens** konton (S-05). Godkännanden går till ägaren eller ägarens
     ersättare (S-12, G-04).
   - Delade personer ser aldrig ägarens DM eller personliga minne (U-04). Minne från en delad persons
     tråd följer M-04; bestäm om det hör till boten eller till personen.
   - Admin kan se delningar. När en person stängs av eller boten flyttas avslutas delningarna,
     eller följer med boten.

   Skriv ett designunderlag först (datamodell, trådmodell, behörighetskontroller, hur boten vet vem
   som talar, minnets räckvidd, logg, API), sedan hubben och sist appen.
4. **N-01: webbpush.** Användaren har valt webbpush:
   - VAPID-nycklar via env, med ett CLI-verktyg som genererar dem.
   - Service worker och `POST/DELETE /me/push-subscriptions` per enhet.
   - Följ notisinställningarna och de obligatoriska notistyperna.
   - Inget känsligt i notisens innehåll, t.ex. inga argument från godkännandekort.
   - Rensa prenumerationer som ger 404 eller 410.
   - Testa mot en fejkad push-adress (`web-push`).
5. **A-01 valvet: oförändrat.** Användaren valde att behålla det egna valvet, ingen extern lösenordshanterare.
6. **Kända luckor:**
   - CSP med nonce för Next.
   - Ingen total budget per ägare, bara per bot.
   - S-08-matchningen är ordbaserad.
   - Ersättarperiodens start och slut skickar ingen uppdatering till "Väntar på dig".
   - Förinställningar för Gmail/Drive i R-08 kräver ett riktigt konto att prova mot.

## 4. Driftsättning på furulabs VPS (nästa konkreta mål)

Användaren vill testa Redaktionen i en egen Docker-stack på furulabs VPS, samma server som Fortnox-MCP:n.
SSH dit finns på användarens dator, inte i molnsessionen.

1. **Undersök först utan att ändra något:**
   - `docker ps`
   - upptagna portar, särskilt 80 och 443
   - befintlig omvänd proxy
   - disk och minne

   Rapportera och fråga innan något ändras. Fortnox-MCP:n får inte påverkas.
2. **Klona repot** till en egen katalog, t.ex. `~/redaktionen`. Repot är privat, så det behövs en
   deploy-nyckel eller token med läsrätt.
3. **Följ `docs/drift.md`** med `docker-compose.prod.yml` och ett eget projektnamn (`-p redaktionen`).
   Generera `POSTGRES_PASSWORD` och `SECRETS_KEY` på servern. Visa dem aldrig i chatten. Spara en kopia
   av `SECRETS_KEY` utanför servern.
4. **Om 80/443 redan är upptagna:** ta inte dem med Redaktionens Caddy. Lägg Redaktionen bakom den
   befintliga proxyn på en egen underdomän, eller tillfälligt på en egen port.
5. **Google-inloggning** kräver domän och en OAuth-klient (`docs/drift.md` avsnitt 3). Till dess:
   första admin via `node dist/user.js add … --admin`. Fråga användaren om domän och Google Workspace.

## 5. Externt som användaren behöver ordna eller ge

- Domän eller underdomän och DNS för servern. Google OAuth-klient (Workspace, Internal).
- Modellnyckel: en OpenRouter-nyckel har använts för skarpa tester. **Den ligger inte i repot och får
  aldrig committas eller loggas.** Användaren har uppmanats att rotera den. Lägg in en ny som admin i
  appen (krypteras med `SECRETS_KEY`).
- Slack-app för Slack-bryggan, om den ska användas på riktigt.
- Nyckel för webbsökning.
- E-posttransport för inbjudningar och e-postleverans.
- Ett Gmail- eller Drive-konto för att prova förinställningarna för mejl- och filtriggers.

## 6. Regler som alltid gäller

Utöver reglerna i `CLAUDE.md`:

- Användarens personuppgifter, som e-post och namn, skickas aldrig till externa tjänster.
- Inga modellnamn i commits, PR:er eller kod utöver den trailer som sessionen anger.
- Skapa inga pull requests om användaren inte ber om det.
