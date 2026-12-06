# Driftguide: Redaktionen på en egen server

Den här guiden tar Redaktionen från repot till en server som teamet når med sina Google-konton:
PostgreSQL 16, hubben, appen och Caddy (automatisk HTTPS) i Docker Compose.

> **Vad som är provat och inte.** Avbilderna har byggts, hela stacken har startats lokalt med Caddy
> och ett lokalt certifikat, migreringarna har körts, första admin har lagts till, inloggning har gjorts
> genom en _fejkad_ Google (samma flöde som det riktiga), säkerhetskopia och återläsning av databasen har
> provats och två av appens end-to-end-tester har körts mot containrarna.
> **Inte provat:** en riktig VPS, riktig DNS och riktiga certifikat från Let's Encrypt, och riktig
> inloggning mot Google (skärmarna i Google Cloud Console nedan är beskrivna efter Googles dokumentation,
> inte klickade igenom). Avsnitt som bygger på det otestade är märkta **(otestat)**.

## 1. Välj server

- **Storlek:** 2 vCPU, 4 GB RAM, 40 GB disk räcker för ett team på 5–15 personer. Webbläsarverktygen
  (Chromium) är det som drar mest minne; använder många det samtidigt, ta 8 GB.
- **Plats:** i Sverige eller EU, så att data stannar inom EU. Exempel: Hetzner (Helsingfors eller
  Tyskland), UpCloud (Stockholm), Glesys (Stockholm/Falkenberg), Scaleway (Paris/Amsterdam).
- **System:** Ubuntu 24.04 LTS eller Debian 12. Installera Docker Engine med Compose-tillägget
  (docs.docker.com/engine/install) och `git`.
- **Brandvägg:** öppna bara 22 (SSH), 80 och 443. Databasen och hubben har inga öppna portar.
- Slå på automatiska säkerhetsuppdateringar (`unattended-upgrades`) och logga in med SSH-nyckel.

## 2. Peka en domän **(otestat)**

Hos den som har hand om domänen: skapa en **A-post** (och **AAAA** om servern har IPv6) för t.ex.
`redaktionen.notisen.se` till serverns adress. Kontrollera innan du startar:

```bash
dig +short redaktionen.notisen.se
```

Caddy hämtar certifikatet själv första gången någon når adressen, men bara om DNS redan pekar rätt
och port 80 och 443 är öppna.

## 3. Skapa Google-inloggningen **(otestat)**

I Google Cloud Console (console.cloud.google.com), inloggad med ett konto i företagets Google Workspace:

1. **Projekt:** välj eller skapa ett projekt, t.ex. "Redaktionen".
2. **Google Auth Platform → Branding (Varumärke):** appnamn "Redaktionen", e-post för support,
   kontaktuppgifter för utvecklare. Logotyp behövs inte.
3. **Google Auth Platform → Audience (Målgrupp):** välj **Internal (Intern)** om alla har konton i
   företagets Workspace – då kan bara organisationens konton logga in och ingen granskning av Google
   behövs. (External går också, men då måste appen publiceras eller personerna läggas till som testanvändare.)
4. **Google Auth Platform → Data Access (Dataåtkomst):** inga extra behörigheter behövs; hubben ber bara
   om `openid`, `email` och `profile`.
5. **Google Auth Platform → Clients (Klienter) → Create client (Skapa klient):**
   - _Application type:_ **Web application**
   - _Name:_ "Redaktionen"
   - _Authorized JavaScript origins:_ `https://redaktionen.notisen.se`
   - _Authorized redirect URIs:_ `https://redaktionen.notisen.se/api/auth/google/callback`
     (exakt så: https, utan snedstreck på slutet; samma som `AUTH_REDIRECT_URI`)
6. Spara. Kopiera **Client ID** och **Client secret** till `.env.prod` (nästa steg). Hemligheten visas
   bara en gång i nyare konsoler; spara den i lösenordshanteraren.

Hubben följer Googles dokumentation för OpenID Connect: kod-flöde med PKCE, `state` och `nonce`,
ID-token kontrolleras mot Googles publicerade nycklar, och `email_verified` krävs.

## 4. Fyll i, starta och lägg till första admin

```bash
git clone <repo> redaktionen && cd redaktionen
cp .env.prod.example .env.prod
chmod 600 .env.prod
```

Fyll i `.env.prod`:

| Variabel                                   | Värde                                                                                               |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `SITE_ADDRESS`                             | `redaktionen.notisen.se`                                                                            |
| `WEB_ORIGIN`                               | `https://redaktionen.notisen.se`                                                                    |
| `HUB_PUBLIC_URL`                           | `https://redaktionen.notisen.se/api`                                                                |
| `POSTGRES_PASSWORD`                        | `openssl rand -hex 24`                                                                              |
| `SECRETS_KEY`                              | `openssl rand -base64 32` – **spara en kopia utanför servern**                                      |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | från steg 3                                                                                         |
| `AUTH_ALLOWED_DOMAINS`                     | t.ex. `notisen.se` om alla med jobbkonto får komma in som medlemmar; tomt = bara de admin lagt till |

Starta (första gången byggs avbilderna, det tar några minuter):

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
docker compose --env-file .env.prod -f docker-compose.prod.yml ps
```

Ordningen sköts av Compose: databasen → `migrate` (kör migreringarna en gång och avslutas; ett lås i
databasen hindrar två körningar samtidigt) → hubben → appen → Caddy. Alla startas om av sig själva
(`restart: unless-stopped`) och har hälsokontroller. Tips: lägg kommandot i ett alias,
`alias rk='docker compose --env-file .env.prod -f docker-compose.prod.yml'`, så blir det `rk ps`, `rk logs -f hub`.

**Första admin** (görs en gång, innan någon loggar in):

```bash
rk exec hub node dist/user.js add martin@notisen.se "Martin" --admin
rk exec hub node dist/user.js list
```

Öppna `https://redaktionen.notisen.se`, logga in med Google. Fler personer lägger admin till i
appen (Inställningar → Personer, när appen har den vyn) eller med samma kommando utan `--admin`.
Den som inte finns och inte har en tillåten domän får en tydlig sida om att hen saknar tillgång.
Hamnar du utelåst: `rk exec hub node dist/user.js admin <e-post>` gör en person till aktiv admin.

**Modelleverantörer** läggs in av admin i appen (Inställningar → Admin). Demomodellen finns bara i
utvecklingsläget.

**Loggar:** allt skrivs till stdout; `rk logs -f hub` (eller `app`, `caddy`). Docker roterar dem
(10 MB × 5 per tjänst). Loggarna innehåller sökvägar utan frågesträngar och aldrig tokens.

## 5. Säkerhetskopiera och läsa tillbaka

Två saker behöver sparas: **databasen** och **hubbens datavolym** (arbetsytor, webbläsarprofiler,
skärmbilder). Och – separat och säkert – **`.env.prod`**, särskilt `SECRETS_KEY`: utan den går de
krypterade nycklarna och tokens i databasen inte att läsa.

```bash
# Databasen (komprimerat format, går att läsa in i en tom databas)
rk exec -T postgres pg_dump -U redaktionen -d redaktionen -Fc > backup-$(date +%F).dump
# Hubbens data (volymen heter <katalognamn>_hubdata, se `docker volume ls`)
docker run --rm -v redaktionen_hubdata:/data:ro -v "$PWD":/backup --user root --entrypoint tar \
  redaktionen-hub:latest czf /backup/hubdata-$(date +%F).tgz -C /data .
```

Kör det varje natt med cron och flytta filerna från servern (t.ex. `rclone` till en lagringstjänst i
EU, eller leverantörens backup av disken). Behåll till exempel 14 dagliga och 8 veckovisa kopior.

**Läsa tillbaka** (på samma eller en ny server med samma `.env.prod`):

```bash
rk up -d postgres
rk exec -T postgres dropdb -U redaktionen --if-exists redaktionen
rk exec -T postgres createdb -U redaktionen redaktionen
rk exec -T postgres pg_restore -U redaktionen -d redaktionen --no-owner < backup-2026-12-06.dump
docker run --rm -v redaktionen_hubdata:/data -v "$PWD":/backup --user root --entrypoint tar \
  redaktionen-hub:latest xzf /backup/hubdata-2026-12-06.tgz -C /data
docker run --rm -v redaktionen_hubdata:/data --user root --entrypoint chown redaktionen-hub:latest -R node:node /data
rk up -d
```

Prova återläsningen någon gång på en annan maskin; en kopia som aldrig lästs tillbaka är inte provad.

## 6. Uppdatera till en ny version

```bash
cd redaktionen
# först en färsk säkerhetskopia (avsnitt 5)
git pull
rk up -d --build
rk ps         # migrate ska ha "Exited (0)", övriga "healthy"
```

Migreringarna körs av `migrate` innan den nya hubben startar. Misslyckas de startar inte hubben;
se `rk logs migrate`. Pågående uppdrag avbryts när hubben startas om (botarna skriver det i tråden);
väntande godkännanden, rutiner och köat arbete finns kvar. Gå tillbaka: `git checkout <förra versionen>`,
`rk up -d --build` och vid behov återläsning av databasen från kopian.

## 7. Byta `SECRETS_KEY`

Gör det om nyckeln kan ha läckt. Alla hemligheter krypteras om i en transaktion – antingen alla
eller ingen:

```bash
rk stop hub
rk run --rm --no-deps -e NEW_SECRETS_KEY="$(openssl rand -base64 32 | tee new-key.txt)" hub node dist/rotate-secrets.js
# Byt SECRETS_KEY i .env.prod till innehållet i new-key.txt, spara den säkert, radera filen.
rk up -d
```

Körs kommandot igen med samma nycklar gör det ingen skada. Webbläsarprofilerna i datavolymen är inte
krypterade med nyckeln (de skyddas av serverns disk och åtkomst).

## 8. Alternativ: bara inom Tailscale

Vill ni inte ha Redaktionen öppen mot internet: installera Tailscale på servern och på allas datorer.

- Hoppa över DNS-steget. Slå på **MagicDNS** och **HTTPS-certifikat** i Tailscales adminpanel; servern
  får ett namn som `redaktionen.tail1234.ts.net`.
- Sätt `SITE_ADDRESS`, `WEB_ORIGIN` och redirect-URI:n hos Google till det namnet (https).
- Caddy hämtar själv certifikat för `*.ts.net`-namn från Tailscale på servern om den når
  Tailscales uttag: lägg till raden
  `- /var/run/tailscale/tailscaled.sock:/var/run/tailscale/tailscaled.sock` under `caddy: volumes:`
  i `docker-compose.prod.yml`. **(otestat)**
- Stäng 80 och 443 i serverns brandvägg mot internet; bara Tailscale-nätet når den.

Google-inloggningen fungerar som vanligt (Google skickar bara tillbaka webbläsaren, inte servern).

## 9. Bra att veta

- **Personer som slutar:** stäng av dem i stället för att radera (PATCH `/admin/users/:id`
  `{"active": false}`). Det loggar ut dem direkt, stoppar deras bots pågående uppdrag och gör att botarna
  inte tar nytt arbete (rutiner hoppas över, andras bots får "ägaren är avstängd", Slack kopplas från).
  Inget raderas; återaktivering startar allt igen.
- **Chromium** körs utan sin egen sandlåda i containern (`BROWSER_SANDBOX=off`), eftersom Dockers
  standardprofil stänger av det den behöver. Containern kör som vanlig användare utan extra rättigheter.
- **E-post från bots** går fortfarande bara till utkorgen i databasen (`EMAIL_TRANSPORT=dev-outbox`);
  riktig utskickning är inte byggd.
- **Hastighetsgränser** (inloggning, webhooks) hålls i hubbens minne och nollställs vid omstart.
- Hubben litar bara på `X-Forwarded-For` från Docker-nätet `172.29.240.0/24`. Krockar nätet med
  något annat på servern: byt det i `docker-compose.prod.yml` (båda ställena).
- **Prova lokalt utan domän och Google:** `docker/compose.local-test.yml` (beskrivning överst i filen)
  startar samma stack med `localhost`, ett lokalt certifikat och en fejkad Google.
- Bakom en proxy som bryter upp TLS kan bygget behöva företagets rotcertifikat:
  `docker build --secret id=build_ca,src=ca.pem …` (se Dockerfilerna).
