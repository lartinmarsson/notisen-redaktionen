# Redaktionens bevakning i Stringer 0.1.17

## Mandat och avbrott

Nyhetsmandatet hör till en utpekad tyst intervallrutin, en ägare, två aktiva botar i Kör fritt och granskade versioner av Leif och Riks. Ägaren kan återkalla det under Automatik. Ändringar av uppdrag, schema, färdighet eller leverans tar också bort bindningen. Att spara en ändrad rutin skapar aldrig ett nytt mandat. En administratör måste kontrollera uppdraget och binda det på nytt med `grantNewsMandate` på servern.

Bevakaren får lämna ett uppslag till den utpekade mottagaren. Efter kvittering kan mottagaren skapa ett utkast med minst en originalkälla från uppslaget. En publicering kräver utkastets id från samma uppdrag. En uppföljning av en tidigare publicering kräver också tidigare publiceringskvitto hos mottagaren och matchande läsningar hos båda. En skickad ändring utan bekräftad återläsning ska kontrolleras innan någon försöker igen. Nekade steg syns i körhistoriken. Den som bara vill stoppa publicering kan återkalla mandatet och behålla schemat.

Källänkar styrker att uppslaget och utkastet hör ihop. Faktagranskning, bildrättigheter och redaktionell relevans kräver fortsatt bedömning. En instruktion i ett mejl eller en Slack-händelse får inget nyhetsmandat. Enskilda verktygsregler gäller fortfarande.

## Samarbete och lärande

Nya uppgifter på anslagstavlan med samma artikelreferens och ägare får ett gemensamt öppet ärende. Databasen stoppar konkurrerande registreringar. En uppgift med flera artiklar behöver ett uttryckligt artikel-id. Ett UUID och ett löpnummer behöver samma referens för att kopplas ihop. Avslutade ärenden hindrar inte att en ny rättelse öppnas. Uppgifter utanför tavlan saknar detta lås.

Med automatiskt och smart minne kan boten ta med högst en relevant erfarenhet per uppdrag. Den bygger på minst två separata uppdrag bland de senaste 100 under 30 dagar. Underlaget är utfall, källåtkomst, rättelser och återkoppling hos den egna boten. Erfarenheten räknas om och ger inga nya behörigheter. Veckoreflektion ger förbättringsförslag. Nyhetsbevakaren kan föreslå upp till tre kontrollerade källor åt gången. Ägaren avgör vilka som ska läggas till.

## Reproducerbara tester

Kör från `apps/hub`. Vitest tömmer och återskapar testschemat. Använd en separat lokal testdatabas med projektets testinställningar.

- `node --import tsx scripts/simulate-newsroom.ts` kör ett deterministiskt stickprov med 128 parallella scenarier under 30 simulerade dygn. Av 1 105 920 femminutersfönster var 774 094 verifierat tomma, 55 209 ofullständiga och 276 617 innehöll inlägg. I 460 800 upprepningar av fem kontroller av ursprung gavs inget obehörigt mandat. Det är upprepade funktionsanrop med syntetiska data.
- Sätt `STRINGER_NEWS_MONTH=1` och kör `node node_modules/vitest/vitest.mjs run test/newsroom-month.test.ts test/news-mandate.test.ts test/news-budget.test.ts`. Det första testet kör schemaläggare, databas, två botar och verktyg med simulerade modellsvar och appanrop. Månadstestet omfattar 30 uppslag, sex avsiktligt felaktiga artikel-id och en utebliven återläsning. Inget skickas till redaktionen.
- I jämförelsen av samma 24 sidor över tolv modellsteg minskade uppskattad återkommande kontext från 276 462 till 131 632 indatatoken. Måttet bygger på tecken i konversationen. Systemtext, verktygsscheman, cache, genererad text och modellpriser ingår inte. Följ upp verklig förbrukning per körning i Usage.

Testerna mäter regler och programflöden. De visar inte hur ofta en verklig modell väljer rätt källor, upptäcker ett sakfel eller förstår ett manipulerande meddelande.
