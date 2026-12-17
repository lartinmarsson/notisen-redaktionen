# Redaktionens bevakning i Stringer 0.1.23

## Resultat den 16 december 2026

I testredaktionen fick Nyhetsbevakaren i uppdrag att hitta fler källor utifrån tidigare kriterier. En sökträff räckte inte. Först när boten hade öppnat tre källor fick ägaren en samlad fråga. När ägaren tackade ja lades de tre till hos rätt bot. Nästa morgon gav samma fynd varken meddelande eller avisering.

| Test | Resultat |
| --- | --- |
| 365 simulerade dygn med två botar | 36 tysta dygn, 73 stopp för fel källa eller artikel-id och 256 simulerade publiceringar. Inga godkännandekort. |
| Kontroll efter publicering | Stringer läste tillbaka rätt artikel i de 110 fall då boten hoppade över det. I samtliga 74 fall där synligheten var oklar markerades körningen som ofullständig. Ingen ompublicering. |
| 12 samtidiga försök att boka samma uppföljning | En bokning för den boten, uppgiften och minuten. |
| Ett arbetspass med 147 syntetiska kommentarer i 24 femminutersintervall | Samma trafikmängd som under två timmar i redaktionen. Det enda inlagda beslutet nådde chatten. Inga rutinkort, citatfrågor eller nollrapporter. |
| 6 400 minnessökningar med samma testdata före och efter ändringen | Samtliga 6 000 förväntade träffar kvar. Antalet ovidkommande träffar gick från 746 till 0 efter att sökningen efter länkregler avgränsats. |
| 70 testfall med stora sökresultat och korta följdsteg | Uppskattad mängd upprepad indata gick från 5 718 090 till 2 046 800 token. Senaste verktygsomgången och källsidorna fanns kvar i jämförelsen. |
| Mandat och inkommande mejl | 1 425 000 utvärderingar av verktygsregler och separat 224 000 mejlkontroller. Alla 171 500 skrivförsök som saknade mandat i mejltestet stoppades. |

Testerna använder återkommande scenarier med varierade indata. Antalen för återläsning och oklar synlighet ingår i publiceringstesterna och kan överlappa. Inga riktiga artiklar, externa meddelanden eller inlägg skapades av simuleringarna.

I Slack-testet kommer bara antalet kommentarer per intervall från redaktionen. Testet matar in förskrivna modellsvar, även felaktigt markerade nollrapporter. Det prövar schemaläggning, läsning och vilken text som når chatten. En bekräftat tom period kan hoppas över utan modell. Under ett pass med nya kommentarer varje gång behöver varje grupp bedömas.

## När någon frågar om ett Facebookinlägg

En fråga om status ska bara leda till läsning. Ett uttryckligt Relay-id eller en artikellänk kan ange vilket ärende som avses. En fråga utan identifierare utgår från meddelandet den besvarar eller närmast föregående meddelande i den privata tråden. En bilaga eller ett nytt otydligt ärende bryter kopplingen till äldre inlägg. När bara artikellänken är känd kontrolleras högst 800 poster på rätt konto. En ofullständig eller tvetydig träff ger inget säkert besked. En kvarvarande länk eller tom borttagningstid räcker aldrig för att avgöra att inlägget ligger kvar. Beskedet gäller vad Relay visar.

## Mandat och avbrott

Nyhetsmandatet hör till en utpekad tyst intervallrutin, en ägare, två aktiva botar i Kör fritt och granskade versioner av Leif och Riks. Ägaren kan återkalla det under Automatik. Ändringar av uppdrag, schema, färdighet eller leverans tar också bort bindningen. Att spara en ändrad rutin skapar aldrig ett nytt mandat. En administratör måste kontrollera uppdraget och binda det på nytt med `grantNewsMandate` på servern.

Bevakaren får lämna ett uppslag till den utpekade mottagaren. Efter kvittering kan mottagaren skapa ett utkast med minst en originalkälla från uppslaget. En separat publicering kräver utkastets id från samma uppdrag. En uppföljning kräver matchande läsningar hos båda och ett tidigare publiceringskvitto hos mottagaren. Även direktpublicering ger ett sådant kvitto när CMS bekräftar att artikeln är synlig. För äldre direktpubliceringar utan kvitto måste båda läsningarna stämma med en enda lyckad publicering hos mottagaren, inklusive artikelns publiceringstid. En skickad ändring utan bekräftad återläsning ska kontrolleras innan någon försöker igen. Nekade steg syns i körhistoriken. Den som bara vill stoppa publicering kan återkalla mandatet och behålla schemat.

Källänkar styrker att uppslaget och utkastet hör ihop. Faktagranskning, bildrättigheter och redaktionell relevans kräver fortsatt bedömning. En instruktion i ett mejl eller en Slack-händelse får inget nyhetsmandat. Enskilda verktygsregler gäller fortfarande.

## Samarbete och lärande

Nya uppgifter på anslagstavlan med samma artikelreferens och ägare får ett gemensamt öppet ärende. Databasen stoppar konkurrerande registreringar. En uppgift med flera artiklar behöver ett uttryckligt artikel-id. Ett UUID och ett löpnummer behöver samma referens för att kopplas ihop. Avslutade ärenden hindrar inte att en ny rättelse öppnas. Uppgifter utanför tavlan saknar detta lås.

Med automatiskt och smart minne kan boten ta med högst en relevant erfarenhet per uppdrag. Den bygger på minst två separata uppdrag bland de senaste 100 under 30 dagar. Underlaget är utfall, källåtkomst, rättelser och återkoppling hos den egna boten. Erfarenheten räknas om och ger inga nya behörigheter. Veckoreflektion ger förbättringsförslag. Nyhetsbevakaren kan föreslå upp till tre kontrollerade källor åt gången. Ägaren avgör vilka som ska läggas till.

## Reproducerbara tester

Kör från `apps/hub`. Vitest tömmer och återskapar testschemat. Använd en separat lokal testdatabas med projektets testinställningar.

- Kör `node node_modules/vitest/vitest.mjs run test/background-slack.test.ts test/quiet-routines.test.ts --no-file-parallelism` för arbetspasset och för att kontrollera vad användaren ser i en pågående och avslutad rutin.

- `node --import tsx scripts/simulate-newsroom.ts` kör ett deterministiskt stickprov med 128 parallella scenarier under 30 simulerade dygn. Av 1 105 920 femminutersfönster var 774 094 verifierat tomma, 55 209 ofullständiga och 276 617 innehöll inlägg. I 460 800 upprepningar av fem kontroller av ursprung gavs inget obehörigt mandat. Det är upprepade funktionsanrop med syntetiska data.
- Sätt `STRINGER_NEWS_MONTH=1` för 30 dagar eller `STRINGER_NEWS_YEAR=1` för 365 dagar och kör `node node_modules/vitest/vitest.mjs run test/newsroom-month.test.ts test/news-mandate.test.ts test/news-budget.test.ts --no-file-parallelism`. Det första testet kör schemaläggare, databas, två botar och verktyg med simulerade modellsvar och appanrop.
- Kör `node node_modules/vitest/vitest.mjs run test/newsroom-discovery.test.ts test/newsroom-learning.test.ts test/newsroom-background.test.ts test/proactive-newsroom.test.ts test/followups.test.ts test/relay-owner.test.ts test/relay-status-question.test.ts test/relay-history.test.ts --no-file-parallelism` för källförslag, tyst bevakning, minne, uppföljningar och Facebookstatus.
- Sätt `MEMORY_SIM_ROUNDS=100`, `MEMORY_SIM_SEED=16122026`, `STRINGER_POLICY_ROUNDS=500` och `STRINGER_MAIL_POLICY_ROUNDS=250`. Kör `node node_modules/vitest/vitest.mjs run test/memory-simulation.test.ts test/autonomy-matrix.test.ts test/mail-authority-matrix.test.ts --no-file-parallelism`.
- I jämförelsen av samma 24 sidor över tolv modellsteg minskade uppskattad återkommande kontext från 276 462 till 131 632 indatatoken. Måttet bygger på tecken i konversationen. Systemtext, verktygsscheman, cache, genererad text och modellpriser ingår inte. Följ upp verklig förbrukning per körning i Usage.

Testerna mäter regler och programflöden. De visar inte hur ofta en verklig modell väljer rätt källor, upptäcker ett sakfel eller förstår ett manipulerande meddelande.
