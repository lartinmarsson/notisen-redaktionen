# Stringer för Windows och macOS

Electron visar den befintliga Stringer-webben på `https://stringer.notisenmedia.se`. En installerad app får samma webbändringar som webbläsaren vid nästa sidladdning. Lokala ändringar i fönster, kortkommando, menyer eller koppling av datorn kräver en ny datorversion.

## Bygg från repots rot

Använd Node 24, npm och en ren kopia av repot. Behåll även `apps/web/public/icons` i kopian. Skrivbordsappen ligger utanför den ordinarie pnpm-arbetsytan och har en egen låsfil. Verktygen hämtar Electron och plattformens paketeringsverktyg vid första bygget.

```sh
cd apps/clients/desktop
npm ci
npm test
npm run smoke
```

Kör `npm run build:win` på en Windows x64-maskin. Katalogen `dist` får en NSIS-installerare för den aktuella användaren och en zip som kan packas upp. Starta `Stringer.exe` ur den uppackade katalogen. Installeraren startar aldrig programmet automatiskt.

Kör `npm run build:mac` på macOS för att bygga DMG och zip för Intel och Apple Silicon. Testa på båda arkitekturerna före distribution. För snabbare lokala byggen kan miljövariabeln `ELECTRON_BUILDER_COMPRESSION_LEVEL` sättas till `1`. Standardbyggena publicerar ingenting.

## Testa utan skarpa konton

`npm test` testar tillstånd, avbrott, återförsök, kodens livslängd, behörigheter och navigering. `npm run smoke` kräver en grafisk miljö. Testet kör ett dolt Electron-fönster med tillfällig profil, avstängd extern DNS, ett lokalt HTTP-testkonto och en simulerad webbsida. Det testar att en riktig HttpOnly-kaka följer med till sessionskontrollen, att en avbruten kod återkallas och att webbappen saknar åtkomst till Electron-gränssnittet för parkoppling. Bilder sparas under `test-output`. Testfiler och testprofil följer aldrig med i apppaketet.

`npm start` öppnar däremot den riktiga tjänsten.

## Koppla och använda

1. Välj **Koppla den här datorn**. I den vanliga webbläsaren öppnas [Koppla app](https://stringer.notisenmedia.se/koppla-app).
2. Logga in med jobbkontot i webbläsaren. Skriv in koden från datorappen och godkänn kopplingen för din egen dator. Håll koden privat.
3. Datorappen öppnar Stringer när den nya sessionen har verifierats. En tidigare kopplad dator med giltig session går direkt till Stringer.
4. Använd **Ctrl + Skift + K** eller **⌘ + Skift + K** för att visa Stringer och söka efter en bot eller grupp. Om ett annat program använder samma kortkommando kan du öppna sökningen via appens meny. Stängningsknappen döljer fönstret. Avsluta via ikonen i systemfältet eller menyraden, **Ctrl + Q** eller **⌘ + Q**. Appen frågar först om webben markerar osparat arbete.

## Minne och bakgrund

Fönstret ligger kvar vid korta byten. När det är dolt väntar Stringer normalt en minut. Väntan kortas till 15 sekunder om det tillgängliga minnet vid döljning understiger både 1 GiB och 10 procent av datorns minne.

- En inaktiv inloggningsvy kan då stängas helt. Ikonen och kortkommandot finns kvar. Vid nästa öppning kontrolleras sessionen igen. Minimerade fönster, pågående parkoppling och öppna arbetsytor undantas.
- En inloggad arbetsyta behåller realtidsanslutningen, aviseringar, utkast och överföringar. Om fönstret fortfarande är dolt, webben saknar flaggan för osparat arbete och minst 2 MiB av bildcachen är oanvänd ber appen Chromium frigöra oanvända resurser i minnet. Ingen schemalagd omladdning sker.
- Sök efter det installerade versionsnumret högst upp i menyn vid Stringer-ikonen. Systemtexterna paketeras på svenska och engelska.

`npm run smoke` förkortar väntan i testmiljön och mäter två cykler av vila och återöppning på inloggningssidan. Den redovisar antal processer, minnesvärden i KiB och tid tills inloggningsknappen är klar. Summan av processernas arbetsminne kan dubbelräkna delade sidor. Resultaten gäller en isolerad testprofil med lokal server och mjukvarurendering. Testet kontrollerar även att pågående koppling och utkast i den inloggade vyn finns kvar.

## Distribution

Standardpaketen är testbyggen utan betrodd utgivare. Windows-paketet är osignerat. På macOS används en [ad hoc-signatur](https://www.electron.build/v26/docs/features/code-signing/code-signing-mac/) för att kontrollera appens integritet efter paketering. Operativsystemet kan visa en varning eller blockera start. Uppdateringsklienten är avstängd i testbyggen.

På macOS kan du kontrollera båda versionerna före distribution.

```sh
codesign --verify --deep --strict --verbose=2 dist/mac-arm64/Stringer.app
codesign --verify --deep --strict --verbose=2 dist/mac/Stringer.app
```

För en framtida signerad kanal krävs en versionshöjning och en betrodd byggmiljö. Ange `STRINGER_SIGNED=1` tillsammans med tillämpliga signeringsnycklar i byggmiljön. På Windows används `STRINGER_WINDOWS_PUBLISHER` för utgivarens certifikatnamn. På macOS behöver byggmiljön även stödja Apples notarisering. Bygget kräver signering när kanalen är påslagen. Se [Electron Forge om signering](https://www.electronforge.io/guides/code-signing) och [Electrons uppdateringsguide](https://www.electronjs.org/docs/latest/tutorial/updates).

Förbered separat distribution av signerade paket, versionsmetadata och blockkartor under `https://stringer.notisenmedia.se/desktop/releases/`. Verifiera en verklig versionsuppgradering på varje plattform innan kanalen aktiveras för användare. Byggkommandona laddar aldrig upp filer. Den signerade klienten kontrollerar kanalen efter start och sedan var sjätte timme. Användaren väljer själv när en färdig uppdatering ska installeras.

## Isolering

Den paketerade klienten använder Chromium-sandlådan och kontextisolering. Webbsidan har ingen Node-åtkomst. Bara det lokala inloggningsfönstret kan begära en kopplingskod. Hemligheten stannar i huvudprocessen. Mikrofon och notiser kräver godkännande. Externa HTTPS-länkar bekräftas innan de öppnas i systemwebbläsaren. Se [Electrons säkerhetsguide](https://www.electronjs.org/docs/latest/tutorial/security) och [Googles regler för OAuth](https://developers.google.com/identity/protocols/oauth2/policies).
