# Stringer för iPhone

## Vad som fungerar i den första versionen

iPhone-appen visar den inloggade Stringer-klienten i en egen WKWebView på https://stringer.notisenmedia.se. Samma botar, chatt, genomsökningar, rutiner och behörigheter gäller på alla enheter. Server och webb uppdateras vid ordinarie leverans från main. Native-ändringar kräver ett nytt appbygge. Utgångsläget är online med egen sessionscookie per enhet. Appen lägger en integritetsskärm över chatten när iOS rapporterar inaktivt läge. Externa länkar öppnas i en separat webbläsarvy.

Google-inloggningen sker i systemwebbläsaren. En engångskod knyter den redan inloggade användaren till telefonen. Appen läser aldrig Google-token eller den befintliga webbläsarens cookies. Sidan /iphone tar emot en egen HttpOnly-session. En annan inloggad enhet kan återkalla den i inställningarna.

## Test på egen telefon

Använd Node 24, npm och [Expo Go för iPhone](https://expo.dev/go). Kör i mappen apps/clients/iphone på ett betrott nätverk där datorn och telefonen kan nå varandra. Den separata npm-låsfilen håller mobilbygget utanför webbens installation.

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd start
```

1. Öppna QR-koden från terminalen med kameran på din iPhone. Välj Expo Go.
2. Starta kopplingen i Stringer och kopiera de åtta tecknen. Öppna kopplingssidan från appen.
3. Logga in i webbläsaren, klistra in koden och kontrollera att den gäller din iPhone. Godkänn och växla tillbaka till appen inom 30 sekunder. En oanvänd kod gäller fem minuter.
4. Kontrollera att samma botar syns som på datorn. Kontrollera ett långsamt svar, ett snabbt svar, tangentbord och växling mellan två botar. Kontrollera även att externa länkar inte ersätter pågående chatt.
5. Kontrollera mikrofon och bilagor i en testtråd utan skarpa kopplingar. Avbryt innan något skickas. Lås telefonen, återgå, tappa anslutningen och återanslut. Verifiera att utloggning och återkallad session leder till ny koppling.
6. Stoppa Expo i terminalen med Ctrl+C. QR-koden gäller bara medan utvecklingsservern körs. Öppna ingen port mot internet.

## Från Expo Go till TestFlight

1. Kontrollera [Expos byggkrav](https://docs.expo.dev/build/setup/) och välj Notisens eget Expo-konto samt rätt Apple-team. Bekräfta att identifieraren `se.notisenmedia.stringer` är tillgänglig. Dokumentera den valda identifieraren före första uppladdningen.
2. Skapa ett eget Expo-projekt i Notisens organisation med EAS CLI. Kör från appmappen enligt [Expos anvisningar för flera appar i samma projekt](https://docs.expo.dev/build-reference/build-with-monorepos/). Spara tilldelat projekt-id i app.json. Kontrollera på ett lokalt byggarkiv att bara klientfiler följer med. Lägg aldrig utvecklarcertifikat, inloggningsuppgifter eller produktionsdata i Git.
3. Provbygg `simulator` för Xcode på Mac eller `preview` för registrerade telefoner. `npm run export:ios` verifierar bara JavaScript och resurser. Det ger ingen signerad IPA.
4. För intern distribution krävs Apple Developer Program och en app i App Store Connect. Välj rätt team och kontrollera appens numeriska Apple-id. Kör produktion och uppladdning separat. När Apple har behandlat bygget väljer ni det i en intern [TestFlight-grupp](https://developer.apple.com/testflight/). Inga testare bjuds in automatiskt av koden.

```powershell
npx eas-cli@latest login
npx eas-cli@latest init
npx eas-cli@latest build --platform ios --profile production
npx eas-cli@latest submit --platform ios --profile production
```

[Expo beskriver uppladdningen till Apple här](https://docs.expo.dev/submit/ios/). Förbered granskningskonto med testdata, integritetstext, supportadress, skärmbilder, beskrivningar för kamera och mikrofon och svar på Apples frågor om kryptering. Faktisk uppladdning kräver behörighet hos Notisen. Förvara nycklar i godkänd tjänst för hemligheter.

## Före en bred lansering

- Prioritera en native-inkorg med push endast för valda händelser och djuplänkar till rätt tråd. Lägg aldrig läsarens namn eller meddelandetext i pushen. Testa på fysisk enhet med ett eget utvecklingsbygge.
- Lägg därefter till delning från iOS, röstinspelning med avbrottshantering och lokala utkast som rensas vid kontobyte. Ingen osäker återsändning av gamla meddelanden vid nätavbrott.
- Mät kallstart, minne efter många botbyten, bakgrundstrafik, batteri och återanslutning på minst två iPhone-modeller. Kontrollera VoiceOver, stora tecken, liggande läge och ljust/mörkt tema. Mät med ett signerat bygge.
- Före publik App Store-distribution behöver appen erbjuda tydlig egen mobilfunktionalitet enligt [Apples riktlinjer för minsta funktionalitet](https://developer.apple.com/app-store/review/guidelines/#minimum-functionality). Expo Go och ett godkänt lokalt kodbygge garanterar varken signering eller godkännande.
