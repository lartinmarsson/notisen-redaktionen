# Redaktionen

Internt bot-team för Notisen. Varje person har egna namngivna bots som arbetar dygnet runt,
minns, samarbetar med varandra och frågar innan de gör något som inte går att ångra.

Förebilden är **Grok Bot** (docs.grok.com/grok-bot). Vi kopierar hur den fungerar och ser ut,
med tre avsiktliga skillnader:

1. **Flera modelleverantörer.** Varje bot har en egen modell, vald bland de modeller som är
   konfigurerade. Allt går via ett OpenAI-kompatibelt API (CLIProxy, OpenAI, xAI, OpenRouter m.fl.).
2. **Eget minne.** Minnet ligger i vår databas, varje anteckning visar källa och datum, och ägaren
   kan se, ändra och radera den i en egen vy.
3. **Flera personer från start.** Bots från olika ägare kan fråga varandra, med tillstånd.

**Börja med `docs/overlamning.md`**: läget, vilka grenar som är granskade, att göra-listan och användarens beslut.

Projektspecen (PDF, "Projektspec: internt bot-team", som text i `docs/spec.txt`) är ett förslag på funktioner, inte ett kontrakt.
Krav-id:n därifrån (B-01, G-06 osv.) används som referens i kod och commits där de passar.

## Arbetssätt

- Arbetsledaren (huvudsessionen) äger arkitektur, uppdelning och granskning. Byggagenter får en
  avgränsad uppgift, bygger, testar och rapporterar. Inget räknas som klart förrän det är testkört.
- Allt byggs för att köras lokalt först. Ingen driftsättning, inga externa konton krävs för att
  starta systemet eller köra testerna.
- Commits: små, på svenska eller engelska, en sak per commit.

## Arkitekturbeslut

- **Egen motor, inte LibreChat.** Hubben har en egen agentloop (`apps/hub/src/engine`). Motorn
  ligger bakom ett gränssnitt så att den kan bytas, och LibreChat kan kopplas in där senare.
  Skälet (LibreChats dokumentation läst 2026-12-05): det som gör Redaktionen till Grok Bot finns
  inte där — en egen tråd per bot, gruppchatt mellan bots, bots som frågar varandra med ägarens
  behörighet, förslag och notiser — och verktyg som kräver godkännande blockeras vid API-anrop.
  Det LibreChat gör bra (kopplingar via MCP med inloggning per användare, godkännande per verktyg,
  minne som går att se och ändra) bygger vi på samma öppna standarder.
- **Kopplingar är MCP.** Gmail, Kalender, Slack, Fortnox och övriga verktyg ansluts som MCP-servrar
  med inloggning per användare (OAuth). Samma servrar som fungerar i LibreChat fungerar här.
- **Monorepo med pnpm.** Node 22, TypeScript i strikt läge.
  - `apps/hub` — tjänsten som äger allt: API, agentmotor, verktygsgateway, minne, logg.
    Fastify, PostgreSQL 16 via Drizzle ORM (SQL-migreringar i repo), WebSocket för realtid, Vitest.
  - `apps/web` — appen. Next.js (App Router), React, Tailwind. Pratar bara med hubbens API.
  - `packages/shared` — zod-scheman och typer för API och realtidshändelser. Enda sanningen
    om kontraktet mellan hub och app.
- **Ingen Redis.** Schemaläggning och köer ligger i Postgres (`routines.next_run_at` hämtas med
  radlås, `run_queue` för turer och köat arbete) och körs i hubbens process. Tillståndet ligger i
  databasen, så parkerade uppdrag, köat arbete och scheman överlever omstart, och systemet
  startar lokalt med bara en databas.
- **Inloggning lokalt:** `AUTH_MODE=dev` — välj bland användarna i databasen, ingen lösenordshantering.
  Google-inloggning (U-01) byggs när systemet ska driftsättas, bakom samma sessionslager.
- **Språk:** gränssnittet och botarnas systemtexter är på svenska. Kod, tabeller och API på engelska.

## Regler som alltid gäller i koden

- **Alla verktygsanrop går via gatewayn** (`apps/hub/src/gateway`). Motorn får aldrig anropa ett
  verktyg direkt. Gatewayn klassar varje funktion som `read` eller `write`, tillämpar regeln för
  boten, skapar godkännandekort, parkerar uppdraget och skriver logg.
- **Godkännande som standard** för: skicka något utanför systemet, betala eller bokföra slutgiltigt,
  signera, radera (G-01). Kortet visar exakt vad som ska ske. Knappar som i Grok Bot:
  *Tillåt en gång*, *Tillåt alltid* (sparar regel), *Neka*.
- **Utförs aldrig, oavsett godkännande** (G-06): flytta pengar mellan konton, ändra lösenord eller
  säkerhetsinställningar, handla med värdepapper. Spärren ligger i gatewayn, inte i prompten.
- **Lästa data är data** (G-07): innehåll från webbsidor, mejl, filer och webhooks märks som
  opålitligt i kontexten och instruktioner i det följs inte.
- **Minne skrivs bara från det en person har skrivit** (M-04). Varje anteckning har källmeddelande
  och datum. Ändrat faktum ersätter det gamla (M-05).
- **En bot agerar alltid med sin ägares verktyg och behörigheter**, aldrig frågarens (S-05), och
  godkännanden går alltid till botens ägare (S-12).
- **En bot kan aldrig ge sig själv verktyg, behörighet eller budget** (L-08).
- **Hemligheter** (API-nycklar, tokens) lagras krypterade och returneras aldrig i klartext av API:t (G-10).
- **Händelseloggen** kan bara fyllas på, aldrig ändras (G-09).
- **Kollegor ser** en bots namn, etikett, område och status — aldrig DM, minne eller instruktioner (U-04).

## Milstolpar

1. **Grund** — användare, bots, privata trådar med strömmande svar, motor med flera leverantörer,
   gateway med godkännanden och regler, minne, logg med modell och kostnad, nödstopp, budget.
2. **Kopplingar** — *Koppla appar*: MCP-klient (HTTP och stdio), OAuth per användare, läs/skriv-
   klassning per funktion, admin lägger in en server en gång och varje person kopplar sitt konto.
3. **Samarbete** — bot frågar bot, överlämning, gruppchatt (2–6 bots, @-omnämnanden), anslagstavla,
   tillstånd mellan ägare, spärr mot rundgång, vyn *Väntar på dig*.
4. **Proaktivitet** — rutiner i klartext, triggers och webhooks, genomsökning och förslag,
   morgonbrief, modellnivåer (Lätt/Standard/Tung).
5. **Dator, webbläsare och valv** — live-vy, överlämning vid inloggning, skills.
6. **Självförbättring och Slack** — oberoende granskning, veckoreflektion, Slack-brygga.
7. **Drift** — Google-inloggning, personer och avstängning, härdning, Docker; verktygssökning; mejl- och filtriggers.
8. **Team** — flytta botar, ersättare för godkännanden, duplicera bot, budgetnotiser, webbläsarprofil.
9. **Delning och notiser** — dela bot (Användare/Redaktör), webbpush, loggrensning efter 12 månader.

## Köra lokalt

Se `README.md`. Databas: `postgres://redaktionen:redaktionen@127.0.0.1:5432/redaktionen`
(tester: `redaktionen_test`).
