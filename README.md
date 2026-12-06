# Redaktionen

Redaktionen är redaktionens interna bot-team. Varje person har egna namngivna AI-bots som
chattar, minns, använder verktyg och frågar innan de gör något som inte går att ångra.
Varje bot kan köra på valfri modell från en OpenAI-kompatibel leverantör, och minnet ligger i
vår egen databas med källa för varje anteckning.

Det här repot innehåller milstolpe 1, backend: `apps/hub` (API, WebSocket, agentmotor,
verktygsgateway, minne, logg) och `packages/shared` (kontraktet). Webbappen (`apps/web`)
byggs separat mot hubbens API. Se `CLAUDE.md` för arkitektur och regler och
`apps/hub/README.md` för alla API-vägar och realtidshändelser.

## Förutsättningar

- Node 22 (≥ 22.12) och pnpm 10
- PostgreSQL 16 – lokalt installerad, eller via Docker (`docker-compose.yml`)
- `openssl` för att skapa en krypteringsnyckel

Inga API-nycklar eller externa konton behövs: den inbyggda modellen **Demo (utan nyckel)**
gör att allt går att prova direkt.

## Starta lokalt

### 1. Databas

**Med Docker:**

```bash
docker compose up -d
```

Det startar PostgreSQL 16 på `127.0.0.1:5432` med användaren `redaktionen`/`redaktionen`
och databaserna `redaktionen` och `redaktionen_test`.

**Utan Docker** (egen PostgreSQL 16):

```bash
sudo -u postgres psql <<'SQL'
CREATE ROLE redaktionen LOGIN PASSWORD 'redaktionen' CREATEDB;
CREATE DATABASE redaktionen OWNER redaktionen;
CREATE DATABASE redaktionen_test OWNER redaktionen;
SQL
```

### 2. Installera och konfigurera

```bash
pnpm install
cp .env.example .env
# Skapa en egen krypteringsnyckel och lägg in den som SECRETS_KEY i .env:
openssl rand -base64 32
```

### 3. Migrera, seeda och starta

```bash
pnpm db:migrate   # skapar tabellerna
pnpm db:seed      # användarna Martin (admin), Fredrik, Kristoffer + demomodellen
pnpm dev:hub      # hubben på http://127.0.0.1:4000
```

Kontrollera: `curl http://127.0.0.1:4000/health`.

**Appen:** `pnpm dev` startar hubben och appen tillsammans (eller `pnpm dev:web` om hubben redan
kör). Öppna **http://localhost:3000** – just `localhost`, inte `127.0.0.1`, eftersom hubbens
`WEB_ORIGIN` är `http://localhost:3000`. Se `apps/web/README.md`.

Utvecklingsinloggningen (`AUTH_MODE=dev`) låter vem som helst logga in som vem som helst.
Därför vägrar hubben starta om `HOST` inte är en loopback-adress (`127.0.0.1`, `::1`,
`localhost`). Vill du ändå nå den från nätverket måste du uttryckligen sätta
`DEV_AUTH_ALLOW_REMOTE=true` i `.env`.

### 4. Prova med curl

```bash
# Välj användare och logga in (cookie sparas i c.txt)
curl -s http://127.0.0.1:4000/auth/dev-users
curl -s -c c.txt -H 'content-type: application/json' \
  -d '{"userId":"<id för Martin>"}' http://127.0.0.1:4000/auth/dev-login

# Första inloggningen skapar boten "Redaktören"
curl -s -b c.txt http://127.0.0.1:4000/bots

# Skriv till boten
curl -s -b c.txt -H 'content-type: application/json' \
  -d '{"text":"mejla test@example.com hej"}' http://127.0.0.1:4000/bots/<botId>/messages

# Se och godkänn väntande åtgärder
curl -s -b c.txt 'http://127.0.0.1:4000/approvals?status=pending'
curl -s -b c.txt -H 'content-type: application/json' -d '{"decision":"allow_once"}' \
  http://127.0.0.1:4000/approvals/<approvalId>/decision

# Mejl som "skickats" i utvecklingsläget
curl -s -b c.txt http://127.0.0.1:4000/dev/outbox
```

Demomodellen förstår bland annat: `kom ihåg …`, `glöm …`, `hämta https://…`,
`mejla namn@exempel.se …`, `skriv fil anteckning.txt …`, `radera fil anteckning.txt`,
`läs fil …`, `lista filer`, `vad är klockan` och `använd <verktyg> {"nyckel": "värde"}`
(eller `anropa …`), som anropar vilket verktyg boten har, till exempel en kopplings verktyg.

## Lägga till en riktig modelleverantör

Alla leverantörer med ett OpenAI-kompatibelt API fungerar (CLIProxy, OpenAI, xAI, OpenRouter
m.fl.). Två sätt:

**Via fil (läses av `pnpm db:seed`).** Kopiera `providers.example.json` till
`providers.local.json` (git-ignorerad) och fyll i:

```json
{
  "providers": [
    {
      "name": "CLIProxy",
      "baseUrl": "http://127.0.0.1:8317/v1",
      "apiKey": "din-nyckel",
      "enabled": true,
      "models": [
        { "name": "gpt-5", "displayName": "GPT-5", "inputPricePerMTok": 1.25, "outputPricePerMTok": 10 }
      ]
    }
  ]
}
```

- `baseUrl` är adressen före `/chat/completions` (oftast slutar den på `/v1`).
- `apiKey` kan utelämnas eller vara `null` om leverantören inte kräver nyckel.
- Priserna anges i USD per miljon tokens och används för kostnad och dagsbudget. Priserna i
  exemplet är bara exempel – kontrollera leverantörens prislista.
- Kör `pnpm db:seed` igen; leverantörer uppdateras efter namn.

**Via API (som admin):** `POST /admin/providers` med `{name, baseUrl, apiKey}`, sedan
`POST /admin/providers/<id>/sync-models` som hämtar leverantörens modellista
(`GET {baseUrl}/models`). Sätt priser med `PATCH /admin/models/<id>`.

API-nycklar krypteras med AES-256-GCM (`SECRETS_KEY`) och returneras aldrig av API:t. Byter
du `SECRETS_KEY` måste nycklarna anges på nytt.

## Kopplingar

En koppling är en MCP-server (Gmail, Kalender, Slack, Fortnox, en egen intern server …) som
ger botarna verktyg. En admin lägger in servern en gång; varje person kopplar sitt eget konto,
och en bot använder alltid sin ägares konto och bara de kopplingar ägaren har gett den
tillgång till (av, läsa eller läsa och skriva). Allt går via gatewayn som andra verktyg.

- **Lägga in en server (admin):** `POST /admin/connectors` med adress och inloggningssätt
  (ingen, delad nyckel, personlig nyckel eller OAuth). En publik server måste ha `https://`;
  `http://` går bara för interna eller lokala adresser. Detaljer och steg för steg:
  `apps/hub/README.md`, avsnittet *Connectors*.
- **Adress att registrera hos OAuth-leverantören:** `<WEB_ORIGIN>/api/connectors/oauth/callback`,
  lokalt `http://localhost:3000/api/connectors/oauth/callback` (ändras med `OAUTH_REDIRECT_URI`).
  Erbjuder servern automatisk klientregistrering behöver du inte registrera något själv.
- **Koppla sitt konto (varje person):** `POST /connectors/<id>/connect`. För OAuth öppnar man
  den inloggningsadress som kommer tillbaka och loggar in hos leverantören (därefter skickas man
  tillbaka till appens sida Koppla appar, `/kopplingar`; ändras med `CONNECTOR_RETURN_URL`); för personlig nyckel
  skickar man med nyckeln. Därefter ger ägaren sina bots tillgång med
  `PUT /bots/<id>/connectors/<kopplings-id>`.
- **Granskning:** en admin klassar varje verktyg som läsa eller skriva. Verktyg som inte är
  granskade behandlas som att de skickar något utanför systemet och **frågar alltid** innan de
  körs. Ändrar servern ett verktygs beskrivning blir det ogranskat igen.
- Kommandokopplingar (program som hubben startar) är avstängda om inte
  `CONNECTOR_COMMANDS_ENABLED=true`.
- Demomodellen kan prova en koppling utan modellnyckel: `använd list_notes` eller
  `anropa <slug>__<verktyg> {"text": "Hej"}`.

## Tester

```bash
pnpm test        # Vitest mot redaktionen_test (töms och migreras vid varje körning)
pnpm typecheck   # TypeScript i alla paket
```

Testerna kör hubbens riktiga HTTP-API och WebSocket med en skriptad testmodell och en lokal
falsk OpenAI-server – inga nycklar eller nätverk behövs. Annan testdatabas:
`TEST_DATABASE_URL=postgres://… pnpm test`.

## Skript i roten

| Skript | Gör |
|---|---|
| `pnpm dev` | Hubben och appen tillsammans |
| `pnpm dev:hub` | Startar hubben med omladdning |
| `pnpm dev:web` | Startar appen på http://localhost:3000 |
| `pnpm db:migrate` | Kör migreringarna i `apps/hub/drizzle` |
| `pnpm db:seed` | Användare, demomodell och `providers.local.json` |
| `pnpm test` | Alla tester |
| `pnpm typecheck` | Typkontroll av alla paket |
| `pnpm test:e2e` | Playwright-tester av appen mot en egen hubb och databas (`redaktionen_e2e`) |
