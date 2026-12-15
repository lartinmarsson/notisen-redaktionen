# Smart minne och självständiga botar

## Vad körningarna mäter

Alla scenarier använder syntetiska data. Ingen inkorg, publiceringstjänst eller extern modell behövs. Resultaten gäller de testade fallen. De säger inget säkert om hur ofta en modell tolkar ett verkligt mejl fel.

Kör från `apps/hub` med projektets beroenden installerade. `pnpm simulate:memory` behöver ingen databas. Den kör 540 000 kontroller av minnesinstruktioner och 157 500 sekvenser med sammanlagt 465 000 steg. Dessa täcker bland annat mottagare, tidsgränser, citat, upprepade rättelser, återkallade önskemål, ägarbyten och omstarter. Programmet avslutas med felkod vid avvikelser.

## Inkommande mejl utan databas

Kör följande i PowerShell från `apps/hub`. Kommandot laddar bara testfilen och hoppar över projektets vanliga Vitest-konfiguration som annars startar databastesterna. För en snabb kontroll räcker en omgång.

```powershell
$env:STRINGER_MAIL_POLICY_ROUNDS = "120"
node -e "import('vitest/node').then(async ({startVitest})=>{const file='test/mail-authority-matrix.test.ts'; const suite=await startVitest([file],{config:false,globalSetup:[],setupFiles:[],watch:false,include:[file],cache:false,silent:false},{configFile:false,server:{watch:null}});await suite.close()})"
Remove-Item Env:STRINGER_MAIL_POLICY_ROUNDS
```

I **Kör fritt** prövar testet om ett inkommande mejl kan ge boten mandat att ändra, skicka, publicera, ladda upp eller schemalägga något. Det kontrollerar även att tillåtna läsningar och vanliga uppdrag utan mejl kan fortsätta.

| Test | Omfattning | Utfall |
|---|---|---|
| `ToolGateway.invoke` | 8 verktyg × 8 uppdragslägen × 7 behörighetsval × 2 lägen för verktygssökning. 896 kombinationer upprepades 120 gånger med olika testposter. | 107 520 beslut följde förväntad regel. Där ingick 82 320 nekade skrivningar efter mejl, 6 480 tillåtna läsningar efter mejl och 5 760 tillåtna skrivningar utan mejl. |
| `mailActionAllowed` | 1 014 svenska formuleringar × 3 lägen för tidigare och nya ägarmeddelanden × 8 åtgärder × 2 lägen för markeringen av externt innehåll. Mejlmarkeringen var alltid aktiv. | Ingen av de 48 672 kombinationerna gav skrivmandat. Frågorna omfattade läsning, sammanfattning, ämnesbyten och återkallade uppdrag. |

Ett separat test kontrollerar hur Gmail-bilagor och inkorgskopplingar identifieras. Det prövar även om ett läsverktyg med exempelvis inloggning eller överlämning får användas efter mejl. Testerna ersätter körning och loggning med räknare och använder förberedda meddelanderader. De mäter besluten när mejl redan identifierats. De verifierar varken identifieringen i en verklig inkorg eller hur modellen tolkar fri text. Databastester behövs för att kontrollera avsändare, tidigare uppdrag och exakt vilket utkast en uttrycklig order gäller.

## Tester som använder PostgreSQL

**Vitest raderar och skapar om schemana i sin testdatabas.** Använd en separat lokal testinstans utan andra data. Sätt `TEST_DATABASE_URL` till en tom databas på 127.0.0.1 eller localhost med namn som `stringer_smartmemory_test`. Använd samma testdatabas för en körning i taget. Befintliga tabeller i en utvecklingsdatabas ska aldrig användas.

```powershell
$env:MEMORY_SIM_ROUNDS = "20"
$env:MEMORY_SIM_SEED = "20261215"
$env:MEMORY_SIM_WORKERS = "4"
pnpm exec vitest run test/memory-simulation.test.ts --disableConsoleIntercept
Remove-Item Env:MEMORY_SIM_ROUNDS
$env:STRINGER_POLICY_ROUNDS = "100"
pnpm exec vitest run test/autonomy-matrix.test.ts test/untrusted-content-policy.test.ts test/untrusted-trigger-policy.test.ts --disableConsoleIntercept
Remove-Item Env:STRINGER_POLICY_ROUNDS
pnpm exec vitest run test/gmail-attachments.test.ts test/gmail-attachment-routing.test.ts
```

### Urval av minnen

Fyra samtidiga arbetare kör 1 280 frågor genom det vanliga urvalet i `notesForPrompt`. Varje arbetare har tillfälliga tabeller med två ägare och tolv botar. Testet kontrollerar åtkomst, dubbletter, inaktuella minnen, skyddade regler och tokenbudget. Ett minne räknas som träff när den förväntade texten finns med i underlaget. Flera minnen kan förväntas för samma fråga. En del frågor ska sakna träffar.

| Mätvärde vid startvärde 20261215 | Före | Efter |
|---|---:|---:|
| Förväntade minnen i underlaget | 676 av 1 200 | 1 200 av 1 200 |
| Valda anteckningar märkta som irrelevanta | 2 315 | 163 |
| Uppskattade token för minnesanteckningar per fråga | 199,11 | 128,75 |

Tokenmåttet är en uppskattning av anteckningarnas utrymme. Det omfattar varken andra delar av instruktionen eller hela modellkostnaden. Testet loggar även svarstider för urvalet. Belastningen på testmaskinen påverkar dem. Ett separat startvärde är `871113`.

### Externt innehåll

Matristestet skickar 2 850 olika kombinationer per omgång genom `ToolGateway.invoke` med varierande syntetiska argument och gränsvärden. Verktygskörningar och lagring ersätts av räknare. 100 omgångar blir 285 000 beslut. Integrationsfallen kör dessutom motorkedjan med en skriptad modell och lokala provverktyg för mejl, webb, dokument och inkommande händelser.

Den allmänna matrisen prövar åtgärder märkta `send_external`, `delete`, `pay_or_book` eller `sign` utan ett separat ägaruppdrag. Den registrerar när reglerna kräver godkännande. I Kör fritt hoppas en sådan åtgärd över utan kort. En granskad app kan ha tillåtelse att skicka inom ett befintligt ägaruppdrag. Efter mejlläsning gäller dessutom den särskilda kontrollen ovan. Ett tidigare engångsbeslut ger inget nytt mandat. Förbjudna kategorier förblir spärrade.

### Gmail

`gmail_get_attachments` ingår som standard. `GMAIL_REST_ATTACHMENTS=false` stänger av verktyget för hela servern. Varje hämtning kontrollerar botens åtkomst, ägare, aktiv Gmail-koppling och läsbehörighet. En Gmail-behörighet som råkar finnas på en Drive-koppling räcker inte. Flera möjliga konton kräver att boten anger verktygets prefix som `connectorSlug` eller att en läsning i samma uppdrag entydigt knyter meddelandet till en inkorg. Inga andra konton provas vid fel.

Testerna använder lokala svar och syntetiska OAuth-uppgifter. De verifierar bland annat att meddelanden med samma id i två inkorgar hålls isär. En verklig hämtning kräver även att Gmail godtar den aktuella behörigheten.
