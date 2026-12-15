# Smart minne och modellval i Stringer

## Prova på en bot

Öppna botens namn, välj **Kunskap** och slå på **Smart minne**. Varje bot har ett eget val. Befintliga botar behåller sitt tidigare beteende tills ägaren slår på piloten. **Automatiskt sparande** under inställningarna styr separat om Stringer får gå igenom dina egna meddelanden i bakgrunden.

| Skriv i botens privata chatt | Förväntad effekt med piloten på |
| --- | --- |
| Länkar ut som du gjorde på SCB ska alltid vara nofollow | Boten kan spara den exakta instruktionen lokalt även efter webbläsning. |
| Kom ihåg för hela redaktionen att dubbelkolla namn | Regeln delas med dina botar i sektionen Redaktionen om boten tillhör den. |
| Kom ihåg för alla mina botar att följa språkpolicyn | Företagsminne för det egna kontot. |
| Kom ihåg att prioritera Vinterfestivalen den här veckan | Anteckningen slutar gälla vid nästa måndag kl. 00.00 svensk tid. |
| Vinterfestivalen är inte intressant längre | En entydig, oskyddad anteckning som tillhör boten kan arkiveras. |
| Vilka modeller kan du använda och vilken reserv har du? | Aktuella val och tillgängliga chattmodeller för just den här boten. |
| Använd GPT som standard och Claude för Tung. Följ den gemensamma reserven. | Boten kan föreslå tillgängliga modellversioner. Kontrollera namn och leverantör på kortet. |
| Byt bara reserv för Tung till Claude. | De andra nivåernas reserver behålls. |

Modellval fungerar även utan piloten. Endast ägaren kan godkänna förslaget. Nya val gäller från nästa uppdrag. En låsning till en specifik modell förhindrar byte till reserv. Den gemensamma reserven förutsätter kompatibla modeller på samma anslutning och att administratören valt en reserv. Ett eget reservval för alla nivåer ersätter tidigare separata reserver för Lätt och Tung. Boten får aldrig API-nycklar från dessa verktyg.

## Vad sparas och delas?

- **Botens egna** är standard för arbetssätt. **Om dig** gäller dina egna botar och kan användas för en enkel identifierande uppgift som ditt namn. **Sektion** följer aktuell sektionsindelning. **Företag** omfattar enbart botar på ditt konto. Alla fyra kan ha sluttid.
- När en extern källa har lästs kräver modellens förslag ett engångsbeslut. Vid en entydig ägarinstruktion bygger Stringer om hela anropet från originalmeddelandet. Modellens förslag till text, mottagare, datum och tidigare anteckning kastas. Vanliga spärrar och krav på godkännande gäller fortfarande.
- Bakgrundsjobbet körs normalt efter två minuters vila. Korta bekräftelser och tydliga regler behöver inget extra modellbesök i piloten. I övriga fall får Lätt högst 20 egna meddelanden och 15 aktuella botanteckningar. Förslag behöver ett källnummer och hamnar hos den enskilda boten. Modellen får bara ersätta sina egna automatiska, oskyddade anteckningar. Jobbet hoppar över uppdrag som redan anropat ett minnesverktyg eller ändrat modellval.
- **Skyddad kärnregel** hindrar boten från att skriva över eller glömma en regel. Slutdatum gäller även för skyddade regler. Utgångna minnen filtreras bort direkt. Den timvisa städningen arkiverar exakta dubbletter med samma målgrupp och giltighetstid i piloten.
- **Historik** visar gamla versioner. Återställning av en tidigare version skapar en separat anteckning. **Arkiv** behåller glömda och utgångna regler. **Papperskorg** ger 30 dagar för återställning. Därefter döljs raden, den raderas inte fysiskt av underhållsjobbet. Om sektionen försvinner kan ägaren välja en ny mottagare via **Inställningar → Om dig**.

## Utvärdering

Det lokala testet `apps/hub/test/smart-memory.test.ts` jämför den tidigare profilen med ett urval bland 500 syntetiska botanteckningar. Uppgiften är att skriva en artikel om vintern. Urvalet ska hitta en gammal regel om länkar och behålla en skyddad språkregel. Stringer använder svensk fulltextsökning i PostgreSQL med lokala ordgrupper för redaktion, försäljning och ekonomi. Det kräver ingen vektortjänst.

Med 1 500 tokens som profiltak sjönk den uppskattade minnestexten från 1 469 till 294 tokens. I en separat mätning tog första uppslaget 44 ms, medianen av 20 upprepade uppslag var 32 ms och P95 var 35 ms. När samma uppgift kördes bland övriga tester med urvalet begränsat till botens egna anteckningar var motsvarande tider 38, 34 och 47 ms. Mätningen avser urvalet i databasen och `noteTokens` uppskattar längden. Historik, verktyg, svarstid från modellen och faktisk fakturering ingår inte. Nya modellverktyg erbjuds vid modellfrågor så att vanliga arbetsuppgifter slipper deras scheman.

## Lärande och uppföljning

En enstaka rättelse ändrar inte skrivstilen permanent. Om samma ägare exempelvis skriver ”Korta ner rubrikerna” och ”Skriv kortare rubriker” i två olika privata uppdrag inom sju dagar kan boten spara preferensen för sig själv. Det gäller längden på rubriker, ingresser, svar, stycken och meningar. En befintlig stilregel går före. Underlaget inför den andra rättelsen finns bara i serverminnet och försvinner vid omstart. Ett bekräftat minne sparas i databasen. Automatiskt sparande måste vara på.

Öppna källan för ett minne under **Kunskap**. Statistiken gäller de senaste 100 slutförda privata svaren under 30 dagar för vald bot och ägare. Stringer sparar ägarens och anteckningarnas id med körningen utifrån det sista modellunderlaget. Uppföljningen kopierar ingen minnestext. Rättelser och anmärkningar från självkontroll eller granskning räknas en gång per svar. Omdömen avser hela svaret. De ger inget bevis för att ett visst minne orsakade ett bra eller dåligt resultat.

När utrymmet är knappt kan ett relevant automatiskt minne få högst två platsers förtur bland andra automatiska träffar om minst tre svar där det var den enda sökträffen fått positivt omdöme och inga svar med minnet fått negativt omdöme, rättelse eller anmärkning. Omdömen ändrar eller raderar aldrig minnen. Inga extra modellanrop behövs för urvalet.

En relevant sektions- eller företagsanteckning kan leda vidare till högst en annan redan delad anteckning via ett gemensamt namn. Båda måste vara synliga för samma bot och ha olika källbotar. Sökningen stannar efter ett steg och väljer inga privata anteckningar genom sådana samband. Urvalet kontrollerar åtkomst och giltighet varje gång.

## Nästa utvärdering

1. Börja med Ricke Riks och Företagsreportern under en vecka. Kontrollera manuellt om källa, målgrupp och slutdatum blev rätt i ett urval om 20 ändringar per bot. Avbryt vid felaktig delning. Att stänga av piloten återställer urvalet. Granska redan sparade anteckningar separat.
2. Jämför samma typer av uppdrag före och efter. Följ kostnad per slutfört uppdrag utan rättelse, tid till första svar, antal minnesfrågor och missade instruktioner. Veckoreflektionen, om den är påslagen, använder befintlig budget och visar återkommande fel och väntan på beslut separat.
3. Utöka ordgrupperna med exempel där urvalet faktiskt missade en relevant källa. Mät träffsäkerhet på fler frågor innan en dyrare söktjänst övervägs. En lyckad hämtning visar att en källa gick att läsa. Faktakvalitet kräver separat kontroll.

## Drift

Migrering `0052_minnesvard.sql` lägger till sju valfria kolumner. `0053_minnesurval.sql` lägger till en valfri kolumn för minnesurvalet i körningen. Driftsätt migreringarna, hubb och webb tillsammans. Kontrollera en äldre klient mot godkännandeflödet och kör ett lästest innan piloten aktiveras. Äldre hubbar saknar filtrering för arkiv och papperskorg. Vid problem med piloten kan ägaren slå av Smart minne i den nya hubben och behålla filtreringen.
