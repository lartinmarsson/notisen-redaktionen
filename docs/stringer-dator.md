# Stringer i webbläsaren och på datorn

Gå till [Stringer](https://stringer.notisenmedia.se). Logga in med Google för att använda webben direkt. Välj **Ladda ner till desktop** på inloggningssidan eller gå direkt till [nedladdningar](https://stringer.notisenmedia.se/desktop). Du kan när som helst fortsätta i webbläsaren med samma konto, botar och konversationer.

## Första gången

1. Välj Windows x64, Mac med Apple-chip eller Mac med Intel-processor. På Mac står typen under **Om den här datorn** i Apple-menyn.
2. De första paketen är testversioner utan verifierad utgivarsignatur. Om operativsystemet stoppar installationen kan du fortsätta på webben.
3. Starta Stringer och välj **Koppla den här datorn**. Webbläsaren öppnar Stringer. Om du behöver logga in använder du ditt vanliga jobbkonto.
4. Kontrollera att adressen är `https://stringer.notisenmedia.se/koppla-app`. Ange engångskoden från den egna appen och godkänn. Koden gäller i fem minuter. Godkänn aldrig en kod som någon annan skickar till dig.

Tryck **Ctrl + Skift + K** på Windows eller **⌘ + Skift + K** på Mac för att söka efter en bot. Om en annan app redan använder kombinationen finns samma val vid Stringer-ikonen i systemfältet eller menyraden. När du stänger fönstret ligger appen kvar där. Välj **Avsluta** för att avsluta helt.

Under **Inställningar → Allmänt → Kopplade datorer** i webbläsaren kan du logga ut en dator på distans. Den får en egen session med högst samma återstående giltighetstid som webbläsarsessionen vid kopplingen.

## Länkar

Från datorversion 0.1.3 öppnas externa HTTPS-länkar direkt i din standardwebbläsare när du klickar, använder mittenknappen eller trycker på Retur på en markerad länk. Chatten ligger kvar. En automatisk omdirigering, till exempel vid anslutning av en app, kan fortfarande kräva ett godkännande.

## Uppdateringar

- **Botar och tjänster** körs på den gemensamma servern.
- **Gränssnittet** laddas från samma webbplats i webbläsaren och datorappen. Vid en ny publicering kan du välja **Visa nyheter** eller **Uppdatera och starta om** nere till höger i datorappen. Stäng rutan om du vill bli påmind om 30 minuter. Uppdateringen är också tillgänglig under ditt namn i **Nytt i Stringer**.
- **Vid omstart** öppnar datorappen från 0.1.2 samma bot eller grupp igen om sessionen är giltig. Med sparade chattutkast eller ett äldre datorprogram laddas bara arbetsytan om. Då följer utkasten med. Spara andra ändringar och avsluta uppladdningar och inspelningar först.
- **Datorprogrammet** behöver ibland en ny installationsfil, till exempel för att ändra kortkommandot. Testversionen har en separat nedladdningslänk i ändringshistoriken. Den första signerade versionen behöver också installeras manuellt. Därefter kan en signerad klient hämta och installera signerade uppdateringar från en aktiverad utgivningskanal. Vid osparat arbete väntar den på ett nytt klick.

## Utgivning

Lägg en ny post först i `apps/web/releases.json` inför en ändring som användarna ska känna till. Ge webbversionen ett eget nummer, ange datum, en kort rubrik och konkreta ändringar. `desktopVersion` är numret på den tillhörande datorappen. Den kan vara oförändrad genom flera webbutgåvor. Skriv enbart offentlig information. Lämna aldrig ut namn på konton, detaljer från uppdrag eller intern driftinformation.

När fönstret visas kontrollerar datorappen `/version` varje minut och webbläsaren var femte minut. Båda kontrollerar även vid återanslutning. Historiken hämtas från `/version/history` när någon vill läsa nyheterna. Vid en publicering utan ny handskriven post ger driftskriptet uppdateringen ett eget tilläggsnummer och beskriver vilka delar som ändrats. En återställning visar historiken för den version som körs.

Utveckling och lokala tester beskrivs i [datorappens README](../apps/clients/desktop/README.md). Vid en ny datorversion uppdateras versionsnumret i `apps/clients/desktop/package.json` och dess låsfil tillsammans. Arbetsflödet Stringer Desktop kör separata byggen i GitHub Actions och kontrollerar båda Mac-paketen. Efter godkända byggen publiceras ett förhandssläpp för `desktop-v<version>` med tre installationsfiler och SHA-256. En redan publicerad version skrivs aldrig över.

Webbservern hämtar filuppgifter från det publika GitHub-repot först när någon besöker nedladdningssidan. Den visar enbart slutförda filer för sitt eget versionsnummer med förväntat namn, adress, storlek och kontrollsumma. Om en fil saknas eller versionskontrollen inte fungerar finns webbläsaralternativet kvar. Vid en återställning visar webben sin tidigare version. GitHubs förhandsversioner används aldrig som kanal för automatiska programuppdateringar.
