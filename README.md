# Redaktionen

Stringer är Notisens interna bot-team (repot och koden heter Redaktionen). Varje person har egna namngivna bots som arbetar dygnet
runt: de chattar, minns, använder verktyg och kopplade appar, samarbetar med varandras bots, kör
rutiner och förslag på egen hand och frågar alltid innan de gör något som inte går att ångra.
Varje bot kör på valfri modell från en OpenAI-kompatibel leverantör, och minnet ligger i vår egen
databas med källa och datum för varje anteckning.

[Smart minne och modellval i chatten](docs/smart-minne.md) beskriver hur piloten fungerar, vad som delas och hur vi mäter resultatet.

## Tre delar

| Del | Vad | Mer |
|---|---|---|
| `apps/hub` | Hubben: API, WebSocket, agentmotor, verktygsgateway, minne, logg, schemaläggning. Fastify, PostgreSQL 16 (Drizzle), Vitest. | `apps/hub/README.md` (alla API-vägar och händelser) |
| `apps/web` | Appen: Next.js, React, Tailwind. Pratar bara med hubben, via `/api/*`. | `apps/web/README.md` |
| `packages/shared` | Kontraktet: zod-scheman och typer för API och realtidshändelser. Enda sanningen mellan hubb och app. | |

Arkitektur och regler: `CLAUDE.md`. Drift på en server (Docker, HTTPS, Google-inloggning,
säkerhetskopior): **`docs/drift.md`**.

## Köra lokalt

Du behöver Node 22 (≥ 22.12), pnpm 10, PostgreSQL 16 och `openssl`. Inga API-nycklar eller
externa konton: den inbyggda modellen **Demo (utan nyckel)** gör att allt går att prova direkt.

```bash
docker compose up -d          # PostgreSQL 16 på 127.0.0.1:5432 (redaktionen/redaktionen,
                              # databaserna redaktionen och redaktionen_test)
pnpm install
cp .env.example .env          # lägg in en egen SECRETS_KEY: openssl rand -base64 32
pnpm db:migrate               # skapar tabellerna
pnpm db:seed                  # Martin (admin), Fredrik, Kristoffer + demomodellen
pnpm dev                      # hubben på http://127.0.0.1:4000 och appen på http://localhost:3000
```

Öppna **http://localhost:3000** (just `localhost`, eftersom `WEB_ORIGIN` är det) och välj en
person i listan. Utvecklingsinloggningen (`AUTH_MODE=dev`) låter vem som helst logga in som vem
som helst, så hubben vägrar starta på en annan adress än loopback om du inte uttryckligen sätter
`DEV_AUTH_ALLOW_REMOTE=true` – och den går aldrig att ha på tillsammans med `AUTH_MODE=google`.

Egen PostgreSQL i stället för Docker:

```bash
sudo -u postgres psql -c "CREATE ROLE redaktionen LOGIN PASSWORD 'redaktionen' CREATEDB" \
  -c "CREATE DATABASE redaktionen OWNER redaktionen" -c "CREATE DATABASE redaktionen_test OWNER redaktionen"
```

Riktiga modeller: kopiera `providers.example.json` till `providers.local.json` (git-ignorerad),
fyll i adress, nyckel och modeller och kör `pnpm db:seed` igen – eller lägg in dem som admin i appen.
Nycklar och tokens lagras krypterade med `SECRETS_KEY` och visas aldrig igen.

## Tester och skript

| Skript | Gör |
|---|---|
| `pnpm dev` / `pnpm dev:hub` / `pnpm dev:web` | Hubben och appen, eller var för sig |
| `pnpm db:migrate`, `pnpm db:seed` | Migreringar (`apps/hub/drizzle`), testanvändare och demomodell |
| `pnpm test` | Hubbens tester (Vitest mot `redaktionen_test`, töms vid varje körning; annan databas med `TEST_DATABASE_URL`) |
| `pnpm typecheck` | Typkontroll av alla paket |
| `pnpm test:e2e` | Appens Playwright-tester mot en egen hubb och databas (`redaktionen_e2e`) |
| `pnpm --filter hub user …` | Lägg till personer från kommandoraden (första admin i drift) |
| `pnpm --filter hub secrets:rotate` | Byt `SECRETS_KEY` och kryptera om alla hemligheter |

Testerna använder en skriptad testmodell och fejkade tjänster (OpenAI, MCP, Slack, Google-inloggning)
– inga nycklar eller nätverk behövs.

## Appen och pushnotiser

Appen heter **Stringer** när den installeras. Den är en webbapp (PWA) med vanliga webbpushnotiser
(VAPID): ingen appbutik, inget Firebase-konto, ingen extern pushtjänst att registrera sig hos.

**Installera**

- **iPhone/iPad** (iOS 16.4 eller senare): öppna appens adress i **Safari** → Dela → **Lägg till på
  hemskärmen**. Öppna Stringer från hemskärmen och slå på pushnotiser där. På iOS fungerar push bara i
  den installerade appen, inte i Safari.
- **Android**: Chrome → menyn → **Installera app** (eller **Lägg till på startskärmen**).
- **Dator**: Chrome eller Edge → installationsikonen i adressfältet, eller knappen **Installera Stringer**
  i tipset högst upp i appen (visas en gång).

**Slå på push:** Inställningar → Notiser → **Pushnotiser på den här enheten** → **Slå på**. Där finns
också **Skicka en testnotis** och listan över dina enheter. Pushen följer samma val som notiserna i appen
(sorter, per bot, arbetstid): det som levereras i appen går samtidigt till enheterna, och det som sparas
till arbetstidens början pushas först då. Godkännanden kommer alltid, men utan kortets innehåll
(mottagare, belopp och text visas bara i appen). Appikonen visar hur många saker som väntar på dig.

**Drift:** hubben skapar ett VAPID-nyckelpar första gången och sparar det krypterat med `SECRETS_KEY`
(det följer med `secrets:rotate`). Vill du styra nycklarna själv: sätt `VAPID_PUBLIC_KEY` och
`VAPID_PRIVATE_KEY` (base64url, som `npx web-push generate-vapid-keys` skriver ut). Byts nyckelparet måste
varje enhet slå på push igen. `VAPID_SUBJECT` (valfri, `mailto:` eller `https://`) är kontaktadressen
pushtjänsterna ser; standard är `https://` + appens domän. Hubben skickar bara till de kända
pushtjänsterna (Google, Mozilla, Apple, Microsoft) över https, så servern behöver kunna nå dem utåt.
Push kräver https (eller `localhost` vid utveckling).
