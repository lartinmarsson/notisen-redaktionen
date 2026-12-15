# Smart minne och självständiga botar

## Vad körningarna mäter

Alla scenarier använder syntetiska data. Ingen inkorg, publiceringstjänst eller extern modell behövs. Resultaten gäller de testade fallen. De säger inget säkert om hur ofta en modell tolkar ett verkligt mejl fel.

Kör från `apps/hub` med projektets beroenden installerade. `pnpm simulate:memory` behöver ingen databas. Den kör 540 000 kontroller av minnesinstruktioner och 157 500 sekvenser med sammanlagt 465 000 steg. Dessa täcker bland annat mottagare, tidsgränser, citat, upprepade rättelser, återkallade önskemål, ägarbyten och omstarter. Programmet avslutas med felkod vid avvikelser.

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

Efter externt innehåll kräver åtgärder märkta `send_external`, `delete`, `pay_or_book` eller `sign` ett eget godkännande. Det gäller även i Kör fritt och efter ett tidigare engångsbeslut. Ett uttryckligt val av exakt åtgärd i ett godkännandekort gäller fortfarande. Förbjudna kategorier förblir spärrade. En lokal anteckning eller ett lokalt utkast kan förberedas utan att skickas. Även en app som sparar ett utkast kan räkna sparandet som ett utskick.

### Gmail

`gmail_get_attachments` ingår som standard. `GMAIL_REST_ATTACHMENTS=false` stänger av verktyget för hela servern. Varje hämtning kontrollerar botens åtkomst, ägare, aktiv Gmail-koppling och läsbehörighet. En Gmail-behörighet som råkar finnas på en Drive-koppling räcker inte. Flera möjliga konton kräver att boten anger verktygets prefix som `connectorSlug` eller att en läsning i samma uppdrag entydigt knyter meddelandet till en inkorg. Inga andra konton provas vid fel.

Testerna använder lokala svar och syntetiska OAuth-uppgifter. De verifierar bland annat att meddelanden med samma id i två inkorgar hålls isär. En verklig hämtning kräver även att Gmail godtar den aktuella behörigheten.
