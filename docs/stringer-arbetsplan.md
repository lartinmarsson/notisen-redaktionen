# Stringer – arbetsplan för en redaktion med en vd

15 december 2026 · Lokal utveckling ovanpå `2d74089`

## Beslut och mått

Det viktigaste provet är hur många användbara resultat nästa kollega kan ta emot per arbetstimme och krona. Följ samtidigt vd-minuter per tusen bolag, andel journalistiska tips som leder till en egen nyhet, rättelser och uteblivna eller dubbla överlämningar. Håll säljdata och skyddat redaktionellt material åtskilda.

Vid varje ändring kör vi först sparade typfall med ett känt facit. Vi följer svarstid, kvalitet, kostnad och bortfall per modellval. Om en förbättring sparar tid men förlorar källor eller precision ska den inte bli standard. Bevara ett separat urval för slutkontroll som aldrig används för att finjustera reglerna.

## Byggt lokalt

### Skapa en färdig eller egen bot

1. Öppna **+ Ny bot**. **Egen bot** är förvalt. Tryck på **Urval +** för att visa **Nyhetsredaktör**, **Tipsredaktör**, **Grävande reporter**, **Nyhetsbevakare** och **Operativ chef**. En mall föreslår namn, område, uppdrag, kompetens och avatar. Varje val har ett eget utkast medan dialogen är öppen. Avbryt rensar utkasten.
2. Anpassa fälten och välj en eller flera kompetenser. För en egen bot öppnar du listan med **Kompetenser**. Området är synligt för teamet. Håll känsliga uppgifter utanför det fältet. Uppdraget sparas som redigerbara instruktioner. Att ta bort en kompetens senare skriver inte om instruktionerna.
3. Välj **Skapa**. I den tomma chatten kan du välja ett första uppdrag, till exempel **Bedöm ett tips**. Det fyller i ett utkast som du kan ändra eller ta bort. Du väljer själv när det ska skickas.
4. Ändra kompetenser under **Automatik → Genomsökning**. De påverkar både chatt och bevakning. Spara bevakning och aktivera schema är separata steg. En befintlig bot med en roll visar den rollen förbockad.

En mall och en egen bot med valda kompetenser startar utan ärvda appar. För mejltips behövs läsåtkomst och för automatisk webbevakning behöver du välja källor och schema. En helt egen bot utan kompetenser följer som tidigare teamets inställning för appar. Anslutning eller återanslutning av en app senare följer teamets ordinarie åtkomstregler. Ingen av mallarna aktiverar webbläsaren eller ger huvudbotsbehörighet.

### Utseende och sektioner

I **Byt namn och utseende** eller botens profil kan du välja glasögon, headset, förstoringsglas, antenn, skyddshjälm, kamera eller slips. Det är bara utseendet som ändras. Alla tidigare former och initialer finns kvar.

Öppna sidomenyn på mobilen och tryck på mappen med ett plus bredvid **Appar**. Skriv ett namn och spara. Den nya sektionen visas direkt i menyn.

### Funktioner och begränsningar

| Område | Så används det | Kontroll och begränsning |
| --- | --- | --- |
| Bevakning | Öppna en bot och välj **Automatik → Genomsökning**. Välj valfria kompetenser och lägg till högst fem offentliga textsidor. Välj schema och budget. | Att spara bevakning aktiverar inget schema. Ett befintligt aktivt schema använder den nya inställningen vid nästa körning. Webbläsning går genom verktygsreglerna. |
| Analysera bara vid ändring | Välj för en ren webbevakning. Första lyckade läsningen, en ändrad sida, ett nytt relevant tavleinlägg eller **Kör nu** ger analys. | Kontrollera räknaren för olästa sidor. En misslyckad läsning behåller föregående jämförelsevärde. Enbart en ny post i inkorgen väcker inte detta läge. |
| Tips och källor | Vid genomsökning kräver alla redaktionella kompetenser underlag eller en hänvisning till ett tavleinlägg. Detta gäller även vid kombination med Operativ chef. | En källhänvisning bevisar inte att en slutsats stämmer. Ingen ny åtkomst till e-post följer med rollen. Använd en separat läsbehörighet och tillgängligt meddelandefilter. |
| Ledning | Ägarens huvudbot kan använda `team_overview` med `fokus="avvikelser"` för att se fel under senaste dygnet, pauser, väntande beslut och fastnade ärenden. | Status hämtas samlat. Kollegaägd botinformation och privata dialoger ingår inte. Profilen Operativ chef ger inga nya behörigheter. |
| Förbättringar | Befintlig veckoreflektion kan lyfta tre körningar med stor indatamängd eller många steg. Den ber om mätbara förenklingar som bevarar kvalitet. | Schemalagda kontroller utan modellsteg filtreras bort. En bot ändrar inte själv sina rättigheter eller sin budget. |
| Modellval | I `delegate_research` kan separata delar märkas `typ="insamling"` eller `typ="analys"`. En enkel del kan använda konfigurerad Lätt-modell hos samma leverantör. | Huvudmodellen behåller helheten, bedömningar och omärkta delar. Låsning, viktigt uppdrag och aktiv reserv hindrar ny växling. Vid tillfälliga leverantörsfel gäller normala återförsök innan delen kan återgå till huvudmodellen. |
| Bolag | `web_search` med `antal=3` ger kortare resultat. Expandera samma sökning inom återanvändningsfönstret. Använd `web_fetch` med `fraga="kontakt"` och valfritt `orgnr` för direktutdrag, källadress och lokal jämförelse. | Synliga adresser är kandidater. Vid flera org.nr, konflikt eller oklar roll krävs vidare kontroll. Verktyget varnar för konflikt. Ett separat CRM måste själv kunna blockera felaktig lagring. |
| Chatt | Snabbvyn för en tråd laddar sammanfattningar. **Visa info** hämtar körlogg med modell, deluppgift, fel, aktivitetstider och andel återanvända tokens där underlaget finns. | Varje rad förenar överlappande intervall inom sin kategori. Två kategorier kan pågå samtidigt. Loggen visar 60 händelser åt gången. |
| Dokument | `read_file` med `sok="skolbibliotek"` och vid behov `pages="20-60"` visar högst tolv träffsidor och text kring första träffen på varje sida. | En PDF kräver textlager. Sidor utan läsbar text markeras. Citat kontrolleras på angiven sida. Ingen automatisk OCR. |
| Bilder | `edit_image` kan maskera med `redact=["10,15,20,25"]`, exportera `output="webp"`, välja fokus vid beskärning och bakgrund vid utfyllnad. | Svarta fält anges i procent från vänster och topp, sedan bredd och höjd på rättvänt original före övriga ändringar. Kontrollera alltid den nya filen visuellt och håll originalet separat. Befintliga `create_image` kräver adminvald bildmodell. |
| MCP | Klistra in en exakt känd serveradress i adminformuläret. För andra publika HTTPS-adresser kan administratören välja **Identifiera inloggning**. | Kontroll gör ett anonymt initialize-anrop. Ingen registrering eller automatisk tilldelning. Tydlig OAuth- eller API-nyckelsignal ger förslag. Enbart Bearer är tvetydigt. Kontrollera header och prefix. |
| Röst | Mikrofon → välj svenska, engelska eller automatiskt → spela in → klar → granska utkast. Byte av bot och avbrott stänger mikrofonen. | Kräver konfigurerad tjänst, HTTPS eller localhost och mikrofonbehörighet. Högst två minuter eller 4 MB. Ingen automatisk skickning till boten. Inspelningen skickas för transkribering till visad värd och sparas inte som ljudfil av Stringer. |

### Driftgränser

Detta är en lokal version. Migrering `0049_bevakning.sql` lägger till två valfria JSON-kolumner på botarna. Konfigurera endast publika källor som får läsas automatiskt. Jämförelsen använder läsbar sidtext, sidtitel, beskrivning och slutadress. Ett nytt datum på en sida kan ge falskt utslag. Vid första läsningen visas början. På långa sidor jämförs sedan kontrollsummor för varje del. Modellen får första ändrade delen och upplysning om fler delar ändrats eller försvunnit. Den kan behöva läsa relevanta delar vidare. Om flera delar ändras samtidigt är en fullständig jämförelse inte garanterad. PDF, avbruten nedladdning och tom sida behandlas som olästa. Vid fel på alla källor kan ett schemalagt jobb markeras klart med olästa källor och utan modellsteg. Kontrollera senaste bevakningsresultatet.

Diktamen är avstängd tills `TRANSCRIPTION_URL` och `TRANSCRIPTION_MODEL` angetts i hubbens miljö. `TRANSCRIPTION_API_KEY` är valfri för en lokal tjänst. Använd en godkänd mottagare och granska dess lagringsrutiner innan verkligt redaktionsljud används. Ingen extern transkribering eller kvalitetsbedömning av verkligt tal ingår i testerna. Kostnaden hos talleverantören redovisas ännu inte per bot. Se [format och språk för ljudtranskribering](https://developers.openai.com/api/docs/guides/speech-to-text).

## Lokala mätningar

Kör `node --import tsx scripts/stringer-benchmark.mjs` i `apps/hub`. Testet använder inga konton. Värdena nedan avser 31 upprepningar efter fyra uppvärmningar på utvecklingsdatorn.

| Delmoment | Utfall | Vad provet mäter |
| --- | --- | --- |
| 32 verktyg | 3,29 ms första passet och 0,069 ms med återanvänt schema | Schemaframställning och JSON-serialisering. Behörigheter och nätverk ingår inte. Samma serialiserade resultat i båda fallen. |
| 80 sidor | 53 023 tecken för hela den syntetiska texten, 235 för ett sökutdrag | Sökträffen på sida 63 bevarades. Tecken är inte debiterade tokens. |
| 100 testsidor | 4,84 ms i median | Redan hämtad enkel HTML, kontaktutdrag och jämförelse. Fyra konstruerade fall för konflikt, okänt nummer, saknad adress och träff. Ingen nätverkstid eller personverifiering. |
| Sex kontroller av en källa | Tre modellstarter | Första läsningen, en ändring och en manuell kontroll. En oläsbar sida och två oförändrade kontroller gav inget modellsteg. |

## Följande arbeten, i prioriterad ordning

1. **Gör resultatet mätbart per bolag.** Lägg till en jobbpost med bolags-id, organisationsnummer, källa, tid, status, förkastningsorsak och ansvarig. Räkna varje unik kandidat och kontrollera att målgruppen inte försvinner vid sidbyte i CRM. Ta ett blindtest med rätt och fel domäner, personkontakter, funktionsadresser, spärrar och bolag där rätt svar är att avstå.
2. **Tåla avbrott och ge nästa kollega kvitto.** Reservera en post tidsbegränsat och fortsätt från senaste säkra steg efter en omstart. Be CRM tillhandahålla en provad, versionslåst ändring och ett unikt kvitto. Återläs före nytt försök. Skapa ett enda säljuppdrag vid bekräftad ändring. Ett säljuppdrag ska inte i sig skicka något.
3. **Mät modellval på samma underlag.** Jämför Lätt, Standard och Tung mot samma källor. Redovisa precision, täckning, väntan, kostnad per accepterad kontakt och hur ofta ägaren måste rätta. Flytta fler uppgifter till billigare modeller först när kvaliteten håller. Visa okända priser separat från verkliga nollkostnader.
4. **Bygg en gemensam händelselista för redaktionen.** Koppla samma beslut i myndighetsflöde, mejltips och protokoll till ett ärende. Bevara datum, ändringar och källor per påstående. Filtrera dubbletter och larma vid upprepade läsfel. Dela endast uppgifter som mottagaren får läsa. Lägg till tydlig rättelsehistorik och mänsklig kontroll av känsliga publiceringar.
5. **Provkör redaktionell röst och bild.** Mät svenska ortnamn, personnamn, tider och siffror med samtyckta ljudprov i gångtrafik. Lägg därefter till avbrytbara röstsamtal med beslutskvitto. För skannade PDF:er behövs säker sidrendering, OCR och visuell granskning av diagram. För nyhetsbilder behövs uppgift om ursprung, rättigheter och vilka ändringar som gjorts.

## Jämförelseunderlag

- [Clay](https://university.clay.com/docs/work-email-waterfall) prövar källor stegvis och slutar vid ett validerat resultat. I Stringer kräver användbarhet också styrkt identitet och roll.
- [Copilot Studio](https://learn.microsoft.com/en-us/microsoft-copilot-studio/authoring-test-bot) har en aktivitetskarta och testmängder. Bygg mätbara godkännandefall per roll ovanpå körloggen.
- [n8n](https://docs.n8n.io/workflows/executions/all-executions/) stödjer återkörning av misslyckade flöden. Prioritera återhämtning per post med kontroll av externa skrivningar.
- [ChatGPT Voice](https://help.openai.com/en/articles/20001274-chatgpt-voice), [bilder](https://help.openai.com/en/articles/11084440-images-in-chatgpt) och [visuell PDF-hantering i Enterprise](https://help.openai.com/en/articles/10029836-optimizing-file-uploads-in-chatgpt-enterprise) är relevanta jämförelser för dokument och samtal.
- [MCP:s auktoriseringsspecifikation](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) beskriver hur servern kan ange OAuth-metadata. Välj inte en godtycklig nyckeltyp på en oklar signal.

## Verifiering den 14 december

- 386 tester i 38 utvalda testfiler på servern passerade. De täcker bland annat verktyg, modellval, behörigheter, parallellkörning, chatt, bild, PDF, röst och proaktivitet. Det var ett urval ur projektets testsvit.
- 19 webbläsartester i sju filer passerade på en separat lokal installation med testkonton och simulerade tjänster. Bland fallen finns botbyte, utkast, mobilvy, mikrofon, kopplingar, förslag och svar under pågående jobb.
- Efter sista serverändringen kördes 62 relevanta tester i fem filer på nytt. De ingår i de 386 ovan. Den utökade bevakningen kontrollerade en testsida tio gånger, med tio HTTP-anrop och sex modellstarter. Ett beslut som ändrades i andra delen kom med direkt utan inledningen. En borttagen del upptäcktes också. Den tidigare tabellens sex kontroller är de första sex i detta test.
- Webb och server byggdes lokalt. Typkontroller för delat paket, webb och server passerade. Testerna styrker teknisk funktion i testmiljön. De mäter varken korrekt person i skarp CRM-data, faktiskt minutpris, journalistiskt värde eller taligenkänning med svensk dialekt.

Vid nästa prov ska gamla och nya versionen få exakt samma underlag. Notera antalet bolag som prövats, andelen som gick att godkänna och antalet felaktiga positiva träffar. Mät sedan hur lång tid de långsammaste fem procenten tar och vad en kontakt som nästa kollega accepterar faktiskt kostar. Ett utelämnat eller okänt pris ska redovisas som okänt.

## Verifiering av botmallar den 15 december

76 servertester och åtta webbläsartester passerade i det lokala urvalet. Där ingick en mall med eget uppdrag, byte mellan utkast, flera kompetenser på mobil, sparade ändringar och en egen bot utan kompetenser. Vi kontrollerade att valda kompetenser påverkar modellens instruktioner, att en bot utan huvudbotsbehörighet behåller den begränsningen och att redan anslutna appar inte ärvs av en mall. **Bedöm ett tips** gav ett redigerbart utkast med noll skickade meddelanden. Testkonton, en simulerad modell och lokala testdatabaser användes. Ingen skarp bot skapades.
