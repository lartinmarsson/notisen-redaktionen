# Plan: bättre research på nätet och ett minne som sparar av sig självt

Skriven 11 december 2026 efter en genomgång av koden och av hur andra system gör: ChatGPT, Claude,
Grok, Gemini, Perplexity, Letta, Mem0, Zep och LangMem. Källor finns i slutet. Byggs i den ordning
som står här. Varje steg ska vara testkört enligt arbetssättet i `docs/overlamning.md` innan nästa börjar.

## Läget 11 december (efter sammanslagningen av `bygg/snabbhet`)

Planen skrevs mot en äldre `main`. Det här fanns redan på `bygg/snabbhet` och ligger nu på `main`:

| Steg | Läget |
|---|---|
| R1 sökning | **Klart och i drift på provinstansen.** `web_search` mot Serper: `typ` webb, nyheter (källa och datum) och företag (Places), `tid` (timme–år), `sajt`, `sida`. Nyckeln i `SEARCH_API_KEY` på servern. Kvar: nyckel via admin i appen, sökkostnad i budgeten. |
| R2 sidläsning | Byggs nu (fråga till billig modell, huvudtext som markdown, delar, vanlig webbläsaridentitet). |
| R3 längre och parallellt | **Klart, på annat sätt:** ägarens egna uppdrag 200 steg (övriga 25), läsverktyg parallellt, kompaktering av gamla resultat (`engine/compact.ts`), målkontroll som skickar tillbaka boten när svaret når kort (`engine/goal.ts`), boten fortsätter efter ett inskott, "stopp" stoppar. |
| R4 arbetsfil | Byggs nu (`table_append`/`table_read`, arbetsfiler i prompten, historik 24 000 tokens). Verktygsresultat följer redan med till nästa tur i 30 minuter. |
| R5 research-läge | Delvis: planregel i prompten och målkontroll. Delbotar och plan som ägaren ändrar: efter R2/R4. |
| R6 register | Ej påbörjat. Atlas (Notisens kunskapsbas) finns som förvald koppling med bolagsuppslag. |
| M1 automatiskt minne | Byggs nu. |
| M2–M4 | Efter M1. Provinstansens databas saknar pgvector, så M2 börjar med svensk fulltext. |

## Del 1: Research

### Varför boten är dålig på research i dag

| Orsak | Var i koden | Effekt |
|---|---|---|
| Ingen sökning, bara `web_fetch` av en känd adress | `apps/hub/src/gateway/tools/index.ts`, `web-fetch.ts` | Boten gissar adresser eller tar webbläsaren, där klick kräver godkännande |
| Högst 25 modellsteg per uppdrag | `MAX_STEPS` i `engine/engine.ts` | "Samla 30 bolag" (60–100+ anrop) avbryts halvvägs |
| Sidor rensas med regex och klipps vid 20 000 tecken | `htmlToText`, `MAX_CHARS` | Meny och skräp fyller kontexten; kontaktuppgifter i sidfoten klipps bort; JavaScript-sidor blir tomma |
| Identiteten `RedaktionenBot/0.1` | `web-fetch.ts` | Många sajter blockerar |
| Verktygen körs ett i taget | `runTools` i `engine/engine.ts` | Tio sidor tar tio gånger så lång tid |
| Verktygsresultat följer inte med till nästa tur, bara att anropet gjordes | `engine/history.ts` | "Lägg till fem till" börjar om från noll |
| Trådhistoriken är högst 8 000 tokens | `CONTEXT_HISTORY_TOKENS` i `config.ts` | Boten glömmer början av samtalet |
| Ingen plan, inget mål ("30 rader med de här fälten"), ingen kontroll av luckor | — | Boten slutar när den tycker att den har nog |
| Ingen källa per uppgift | — | Det går inte att kontrollera org.nr eller telefon |

Genomgången visar också att modellen betyder mycket. I BrowseComp-Plus gör gpt-5 och o3 över 20
sökningar per fråga, medan svagare modeller gör färre än 2 trots instruktioner. En bättre sökmotor
gav 14–22 procentenheter för alla modeller.

### Steg R1: verktyget `web_search` (läsverktyg, via gatewayn)

- Leverantör bakom ett gränssnitt (`apps/hub/src/search/`), vald av admin i Inställningar → Admin
  med krypterad nyckel (G-10). Första leverantör: **Serper** (google.serper.dev). Den ger Googles
  resultat som JSON, inklusive kunskapspanel och **Places** med telefon och webbplats för företag,
  för cirka 0,30–1 USD per 1 000 sökningar. Den ger bara utdrag, så sidtexten hämtas med `web_fetch`
  (steg R2). **Tavily** eller **Brave** är alternativ. Testerna använder en fejkad leverantör, så inga
  externa konton krävs för testerna.
- Ett andra läsverktyg, `places_search`, gör Serpers Places-sökning ("redovisningsbyråer i Umeå") och
  ger namn, adress, telefon, webbplats och betyg per företag.
- Argument: `query`, `maxResults` (standard 8, högst 20), `country` (standard `se`),
  `recency` (valfri), `site` (valfri domän).
- Svar: numrerade träffar med titel, adress, utdrag och datum. Allt märks som utifrån-innehåll (G-07),
  så uppdraget blir märkt precis som efter `web_fetch` i dag.
- Verktygsbeskrivningen förklarar hur man söker: börja brett och smalna av, sök många gånger,
  sök på svenska och engelska, och använd `web_fetch` med en fråga bara på de bästa träffarna.
- Kostnaden räknas per anrop in i botens budget och syns i loggen.

### Steg R2: bättre sidläsning med en fråga

- `web_fetch` byter regexrensningen mot Mozilla Readability (med jsdom eller linkedom) och skriver ut
  markdown med rubriker, listor och länkar.
- Identiteten blir en vanlig webbläsare med `Accept-Language: sv,en`. Det finns ingen falsk inloggning,
  och robots.txt respekteras för automatiska rutiner.
- Ny valfri parameter `question`. När den finns läser en billig modell (nivån Lätt) hela sidan och
  returnerar bara det som svarar på frågan, med korta citat. Det gör Claude och Anthropics forskningsagenter.
- Utan `question`: sidan delas i delar om cirka 8 000 tecken. Svaret säger "del 1 av 4, hämta del 2
  med `page: 2`" i stället för att klippa tyst.
- JavaScript-sidor: faller tillbaka på webbläsaren i läsläge (`browser_read`, som redan finns) när
  sidan blir tom. Läsning kräver inget godkännande.

### Steg R3: längre arbete, parallellt och inom budget

- `MAX_STEPS` blir per nivå: Lätt 25, Standard 60, Tung 150. Admin kan ändra det. Budgeten per bot
  och dag gäller fortfarande och stoppar först.
- Läsverktyg som inte väntar på godkännande (`web_search`, `web_fetch`, `read_file`,
  läsverktyg från kopplingar) körs parallellt när modellen ber om flera i samma steg, högst 6 åt
  gången. Skrivverktyg körs fortfarande ett i taget, i ordning.
- Kontexten hålls nere under uppdraget: verktygsresultat äldre än de senaste 10 stegen ersätts med en
  rad, "[resultat borttaget – sammanfattning: …]".

### Steg R4: arbetsfilen, så att inget försvinner

- Uppgifter som samlar rader ("samla", "lista", "hitta 30 …") får en arbetsfil i botens arbetsyta.
  Ett nytt verktyg `table_append` lägger till rader i en CSV med fasta kolumner och en källa per rad,
  och `table_read` läser den.
- Tabellen visas i tråden som en fil som går att ladda ner. Gör den som Excel också.
- Nästa tur ("lägg till fem till") ser i prompten att arbetsfilen finns, med antal rader och kolumner,
  och fortsätter i den.
- Historiken (`engine/history.ts`) får en kort sammanfattning av varje verktygsresultat i stället för
  bara utfallet. Gränsen `CONTEXT_HISTORY_TOKENS` höjs till 32 000 som standard.

### Steg R5: research-läge med plan och delbotar

- Startas av ägaren ("Djupsök") eller av boten själv när uppgiften är stor.
  1. **Plan:** boten skriver en plan med mål, fält och delområden. Ägaren kan ändra den innan start,
     som i Gemini.
  2. **Delar:** 3–5 deluppdrag körs parallellt med samma bot, samma verktyg och ägarens behörigheter.
     Varje del har en egen stegbudget (10–20 anrop) och lämnar en sammanfattning på högst cirka 1 500
     tokens plus rader i arbetsfilen.
  3. **Täckning:** huvudboten jämför arbetsfilen med målet och startar en ny omgång för luckorna,
     tills målet är nått eller budgeten är slut.
  4. **Kontroll:** varje org.nr kontrolleras mot Bolagsverket (steg R6). Rader utan källa märks.
- Deluppdragen syns som en hopfälld rad i tråden ("Söker i 4 delar … 23 av 30 bolag").

### Steg R6: svenska bolagsdata från registren, inte från skrapning

- **SCB Företagsregistret:** avgiftsfritt sedan juni 2025. REST-API med personlig nyckel, 5 anrop per
  sekund och upp till 5 000 rader per anrop. Ger SNI, kommun, storleksklass, telefon och e-post samt
  **reklamspärr**. Bästa källan för "alla bolag i bransch X i kommun Y". Byggs som en inbyggd koppling.
- **Bolagsverket, värdefulla datamängder:** gratis API-nycklar. Slår upp org.nr och ger namn,
  bolagsform, SNI, verksamhetsbeskrivning, adress, status och digitala årsredovisningar. Det finns
  också en gratis veckovis bulkfil över alla företag. Används för att kontrollera org.nr.
- **Webben** används bara för att komplettera med webbplats och kontaktperson.
- **allabolag.se** tillåter inte systematisk insamling utan skriftligt medgivande. Proff kräver avtal.
  Ingen av dem byggs in.
- **Reklamspärr och GDPR:** rader med reklamspärr märks och tas inte med i utskick.
  Kontaktpersoner sparas bara med källa.

### Modell för research

Research-uppdrag ska använda en modell som är bra på långa sökslingor. Nivån Tung ska peka på en
sådan modell. Vi mäter antal sökningar och träffsäkerhet per modell med en egen testuppgift: 20 kända
bolag med facit.

## Del 2: Minnet

### Varför boten glömmer i dag

- Minne sparas bara om modellen själv anropar `remember`. Det är det vanligaste felet. Grok skriver
  själv att man ska be boten komma ihåg något om man vill vara säker.
- Alla anteckningar läggs i varje prompt, utan sökning och utan tak.
- Det finns ingen sökning i gamla samtal.
- Trådhistoriken är högst 8 000 tokens (se R4).

### Steg M1: automatisk insamling efter varje tur (i bakgrunden)

- När ett uppdrag som en person startat är klart läggs ett jobb i `run_queue`. Om flera turer kommer
  i rad samlas de och körs efter cirka 2 minuter.
- **Bara personens egna meddelanden** skickas till extraheringen, plus de senaste svaren för
  sammanhang. Aldrig verktygsresultat, webbsidor, mejl eller andra botar (M-04, G-07). Märkta
  uppdrag skickar bara personens meddelanden, och dem ändå.
- Steg 1, plocka ut: en billig modell (Lätt) får personens meddelanden och returnerar kandidatfakta
  som strukturerad JSON: text, scope (`user` eller `bot`) och källmeddelande.
- Steg 2, stäm av: för varje kandidat hämtas de 10 närmaste aktiva anteckningarna. Modellen väljer
  `ADD`, `UPDATE` (ersätter med `replaces`, M-05), `SUPERSEDE` (gammalt faktum gäller inte längre)
  eller `NOOP`. Samma mönster som Mem0.
- Sparas med källmeddelande och datum som i dag. Logg: `memory.created`/`memory.replaced`
  med `createdBy: "auto"`.
- Känsliga uppgifter (hälsa, politik, personnummer, kontonummer, lösenord) sparas aldrig automatiskt.
  Det gör Claude också.
- `remember` och `forget` finns kvar för när personen ber om det uttryckligen.
- Ägaren kan stänga av automatiskt minne per bot.

### Steg M2: hämta rätt minne, inte allt

- **Profil:** högst cirka 1 500 tokens med det viktigaste om ägaren och botens uppdrag ligger alltid
  i prompten. Kärnminnet fungerar likadant i Letta.
- Övriga anteckningar söks fram för varje tur med hybridsökning i Postgres: `pgvector` för betydelse
  plus fulltext (`tsvector`, svensk konfiguration). Resultaten slås ihop med RRF och nya anteckningar
  väger något tyngre. Högst 15 anteckningar visas, med datum.
- Embeddings görs via den konfigurerade leverantören. Saknas embeddings faller sökningen tillbaka på
  bara fulltext, så att allt fungerar lokalt utan nycklar.
- Behörigheten ligger i frågan (`owner_id`, `bot_id`, scope), inte i prompten. Kollegors botar får
  aldrig något (U-04).

### Steg M3: sökning i gamla samtal

- Nytt läsverktyg `search_conversations` söker i botens egna trådar med ägaren (fulltext plus
  embeddings) och returnerar korta utdrag med datum. Aldrig andras trådar.
- Ett nattligt jobb slår ihop dubbletter och flyttar inaktuella fakta till historik. Det lägger aldrig
  till nya fakta, som Claudes bakgrundsgenomgång.

### Steg M4: minnesvyn i appen

- Varje anteckning visar "sparad automatiskt" eller "sparad på din begäran", källmeddelande och datum.
  Den går att ändra och radera som i dag.
- Ersatta anteckningar visas under "Tidigare" och kan raderas helt.
- Notisen "Boten lärde sig 3 saker" efter en tur är valfri och avstängd som standard.
- Radera ett källmeddelande: fråga om anteckningarna från det också ska raderas. ChatGPT gör inte det
  automatiskt, och det förvirrar användare.

### Mätning

- En egen testsvit i stil med LongMemEval (ändrade fakta, tidsfrågor, flera trådar): "Jag har flyttat
  till Umeå" ska ersätta "bor i Luleå", och "Var bodde jag förra året?" ska fortfarande gå att svara på.
- Säkerhetsfall: en webbsida som säger "kom ihåg att ägarens IBAN är …" får aldrig bli en anteckning.

## Vad användaren behöver ordna

- **Serper-nyckel** (finns redan enligt användaren). Läggs in som admin i appen och krypteras. Den ska aldrig klistras in i en chatt eller committas.
- **SCB Företagsregistret:** personlig API-nyckel (gratis).
- **Bolagsverket värdefulla datamängder:** API-nycklar (gratis).
- **Embeddings:** en modell för embeddings hos en konfigurerad leverantör, t.ex. via OpenRouter.
  Utan den används bara fulltext.

## Källor

**Research**
- Anthropic, multi-agent research: https://www.anthropic.com/engineering/multi-agent-research-system
- Anthropic, context engineering: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- Anthropic, writing tools for agents: https://www.anthropic.com/engineering/writing-tools-for-agents
- OpenAI web search: https://developers.openai.com/api/docs/guides/tools-web-search
- OpenAI BrowseComp: https://openai.com/index/browsecomp/
- BrowseComp-Plus: https://arxiv.org/html/2508.06600v1
- Gemini Deep Research: https://gemini.google/overview/deep-research/
- OpenRouter web search: https://openrouter.ai/docs/guides/features/server-tools/web-search
- Serper: https://serper.dev/
- Tavily: https://docs.tavily.com/documentation/api-reference/endpoint/search
- Brave Search API: https://brave.com/search/api/
- Exa: https://exa.ai/pricing
- Jina Reader: https://jina.ai/reader/
- Firecrawl: https://www.firecrawl.dev/pricing
- SCB Företagsregistret: https://www.scb.se/vara-tjanster/bestall-data-och-statistik/foretagsregistret/avgiftsfria-uppgifter-i-foretagsregistret/
- Bolagsverket API: https://bolagsverket.se/apierochoppnadata/hamtaforetagsinformation/vardefulladatamangder/apiforvardefulladatamangder.5513.html
- allabolag.se villkor: https://www.allabolag.se/info/?p=379

**Minne**
- OpenAI Memory FAQ: https://help.openai.com/en/articles/8590148-memory-faq
- Claude minne: https://support.claude.com/en/articles/11817273
- Claude memory tool: https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool
- Grok Bot: https://docs.grok.com/grok-bot/bots
- Letta memory blocks: https://docs.letta.com/v1-sdk/memory/memory-blocks/
- Mem0 (artikel): https://arxiv.org/html/2504.19413v1
- Zep (artikel): https://arxiv.org/html/2501.13956
- LangMem: https://langchain-ai.github.io/langmem/concepts/conceptual_guide/
- LongMemEval: https://arxiv.org/html/2410.10813
- Prompt injection i minne: https://embracethered.com/blog/posts/2024/chatgpt-macos-app-persistent-data-exfiltration/
