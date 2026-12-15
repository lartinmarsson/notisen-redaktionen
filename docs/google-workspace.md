# Google Workspace i Stringer

Öppna **Appar → Google Workspace**, markera de tjänster du vill använda och välj **Anslut Google**. En sökning på exempelvis *Sheets* förväljer Google Kalkylark. I datorappen fortsätter du i webbläsaren med samma Stringer-konto. Välj Google-konto där. Start och återkomst behöver ske i samma webbläsarsession.

En administratör kan lägga till tjänster i katalogen. Varje person godkänner åtkomst till sitt eget konto. Befintliga konton, avstängda tjänster och egna anpassningar ersätts aldrig av gruppvalet. Öppna den enskilda appen för att ansluta igen eller hantera fler konton.

## För administratörer

1. Finns en tidigare Gmail-koppling eller annan aktiv Google-mall med sparad webbklient använder Stringer de inställningarna. Vid flera klienter väljer du den vars Google Cloud-projekt har rätt tjänster aktiverade. Första gången anger du webbklientens id och hemlighet i Stringer.
2. Aktivera tjänstens API och MCP-API i samma projekt. För Kalkylark gäller [Googles instruktioner för Sheets](https://developers.google.com/workspace/sheets/api/guides/configure-mcp-server). Kontrollera webbklientens inställning för AI-agenter och registrera den exakta omdirigeringsadressen som visas i Stringer.
3. Öppna **Google Cloud och behörigheter** i dialogen för att se vilka behörigheter som behöver finnas under *Data Access*. Kalkylark, Dokument och Presentationer begär också läsrätt till Drive. En separat Drive-app läggs till när du markerar den.
4. Efter godkännandet hämtar Stringer verktygen. Om en app är ansluten men inga verktyg visas, kontrollera **Inställningar → Kopplingar** och synkronisera verktygen efter att du kontrollerat projektets API:er. Granska verktygen enligt ordinarie rutin.
5. Under respektive app ser du vilka bots som har åtkomst. Den befintliga inställningen `CONNECTOR_AUTO_ACCESS` gäller även här. Manuella val per bot bevaras.

Om du avbryter eller bara godkänner vissa av de nödvändiga behörigheterna sparas inga nya personliga anslutningar. De appmallar en administratör lagt till finns kvar för nästa försök. Öppna Google Workspace igen och välj färre tjänster eller ge de begärda behörigheterna.

## Så hanteras anslutningen

- Hubben känner igen sparade klienter via de exakta Google-adresserna i [tjänstekatalogen](../packages/shared/src/google-workspace.ts). Den använder klientuppgifterna på servern och lämnar aldrig ut en sparad hemlighet till webbappen.
- Varje godkännande använder en sessionsbunden engångskod med PKCE. Stringer begär de valda tjänsternas samlade behörigheter. Befintliga Gmail-token kopieras aldrig till andra tjänster. När du godkänner flera tjänster tillsammans delar dessa nya anslutningar ett Google-godkännande. Inloggningsuppgifterna lagras krypterat per person och koppling.
- **Koppla från** tar bort den personliga anslutningen i Stringer. Om du har andra Google-anslutningar i samma projekt behålls deras behörigheter hos Google. En [återkallelse hos Google](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke) kan påverka hela projektet. För att dra tillbaka alla behörigheter kan du använda [Google-kontots lista över kopplingar](https://myaccount.google.com/connections).
