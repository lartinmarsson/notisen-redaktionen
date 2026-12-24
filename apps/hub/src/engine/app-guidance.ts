import { sourceRule } from "../gateway/article-sources.js";
import type { SourceReader } from "../gateway/types.js";
import { chatLinks } from "./news-context.js";

// A topic hint chooses fixed guidance only. It can never grant permission or
// promote a pasted report, name or reader request into the system message.
const reportTopic = /felanm[äa]l|error[-_ ]reports?|sakfel|bildfel|faktafel|rättelse|faktagransk|fel(?:aktig)? (?:uppgift|person|artikel|bild|rubrik)|(?:fel|rätta|granska) (?:i |på )?(?:den här |den )?(?:artik|bild|rubrik|ingress)|(?:artikeln|bilden|rubriken|uppgiften) (?:är|visar|har) fel/iu;

// Hints for a private comparison, never a tool call or a grant of access.
export function articleReaders(topic?: string): SourceReader[] {
  const task = topic?.normalize("NFC");
  if (!task) return [];
  const mail = /mejl|mail|e-post|inkorg/iu.test(task);
  const article = /\b(?:riks)?artik(?:el|eln|lar|larna)\b/iu.test(task);
  const own = /\b(?:vår[at]?|egen|egna|hub|hubben|vi (?:redan )?(?:gjort|skrivit|publicerat))\b/iu.test(task);
  // A name match only offers a reader. Never infer ownership or send a URL from this match.
  const local = /(?:^|[\s(<\[])(?:https?:\/\/)?(?:(?:www\.)?[\p{L}\d-]+(?:nytt|direkt|idag)\.se|(?!www\.)[\p{L}\d-]+\.notisen\.se)\/\S/iu.test(task);
  const national = /(?:^|[\s(<\[])(?:https?:\/\/)?(?:www\.)?notisen\.se(?:\/|\s|$)|\briksartik/iu.test(task);
  const readers: SourceReader[] = [];
  if (local || (article && !national && (own || (mail && /fråg|jämför|besvar|redan svar/iu.test(task))))) readers.push("hub");
  if (national) readers.push("riks");
  if (readers.length && mail) readers.push("gmail");
  return readers;
}

/** Produce only fixed work instructions. Neither task text nor external data is interpolated. */
export function addAppGuidance(lines: string[], hints: ReadonlySet<string> | undefined, ownerTask?: string) {
  // Connector-specific guidance belongs to offered operations, never to the
  // display name of a bot or a tool prefix. Keep variable topic hints last.
  const publisher = hints?.has("hub.publish") || hints?.has("riks.publish");
  if (publisher) lines.push("Vid direkt publiceringsorder, använd utkastets id för bild och publicering. Ändra då bara bildfält i bildsteget. Publicera en gång och länka. Verktyget sköter godkännandet.");
  if (hints?.has("riks.draft") || hints?.has("riks.update") || hints?.has("riks.publish")) lines.push(sourceRule);
  if (publisher || hints?.has("read.hub") || hints?.has("read.riks")) {
    lines.push("Samordna rättelser inom mandatet via task_create med articleId. Läs egna artiklar i CMS först om du har åtkomst. Använd UUID eller offentlig artikellänk. Verifiera sajt och artikel mot svaret. Testa läsarvyn separat vid behov.");
  }
  const social = ownerTask && /facebook|\bfb\b|\brelay\b|inlägget/iu.test(ownerTask);
  if (social || (publisher && !ownerTask)) lines.push(chatLinks);
  // Keep the task-specific guidance out of the cacheable prefix.
  if (ownerTask && hints?.size) {
    if (social && hints?.has("relay.get_post")) {
      lines.push("Håll isär felanmälningar efter sajt och artikellänk. Kontrollera Facebook med Relay get_post. En kvarvarande URL, tom removedFromPlatformAt eller ett lokalt stopp visar inte att inlägget ligger kvar. Ange källan och skilj status från vem som utförde åtgärden.");
      lines.push("", "Använd lästa uppgifter från Relay. Vid oklarhet om ett bestämt Facebookinlägg, visa sidan och hela Relay-id:t i bakgrunden till ask_owner och ge konkreta val som Ta bort inlägget eller Behåll. Om ägaren valt att ersätta det, verifiera borttagningen före publicering. Ersätt bara det valda inlägget. Ett knappval är aldrig ett kvitto på att något har utförts.");
    }
    if (social && /bild/iu.test(ownerTask)) {
      lines.push("Ett läsarklagomål i sig är inget beslut om byte. Vid uttrycklig beställning av samma bildbyte i två kanaler, läs före och efter. Vid överlämning, skicka artikellänken och den sparade bildadressen till rätt kollega.");
      if (hints?.has("relay.replace_post_image")) lines.push("Använd replace_post_image på det matchande befintliga inlägget, utan ompublicering.");
    }
    if (social && hints?.has("relay.unpublish_post") && hints.has("relay.get_post") &&
        /(?:avpublicera|radera|(?:ta|plocka) (?:bort|ner|ned))\b/iu.test(ownerTask)) {
      lines.push("", "Vid en uttrycklig order om ett bestämt Facebookinlägg, kontrollera sida och inlägg i Relay. Använd unpublish_post med rätt postId och confirm=true. Vid dubbletter skilj det gamla från det nya. Enbart verifierad status räknas. Är målet oklart, be om länken i stället för att hänvisa till manuell borttagning. Vid en statusfråga, läs bara.");
    }
    const readers = articleReaders(ownerTask);
    if (readers.length && (hints?.has("read.hub") || hints?.has("read.riks"))) {
      lines.push(
        "",
        ...(readers.includes("hub") && hints.has("read.hub") ? ["För egna lokala artiklar använd Hub article."] : []),
        ...(readers.includes("riks") && hints.has("read.riks") ? ["För Notisen.se använd Riks get_article."] : []),
        "Ta bort spårning från länkar. CMS bekräftar inte att webbsidan går att öppna. Vid webbfel, förklara kort bara om det påverkar uppgiften eller ägaren frågar.",
      );
      if (readers.includes("gmail")) {
        lines.push("Vid jämförelse med mejl, läs hela den berörda tråden. Sökutdrag räcker inte. Föreslå bara obesvarade frågor. Nämn kort om något underlag saknas. Skicka inget utan uppdrag.");
      }
    }
  }
  const editorial = publisher || hints?.has("read.hub") || hints?.has("read.riks") || hints?.has("relay.get_post");
  if (ownerTask && editorial && reportTopic.test(ownerTask.normalize("NFC"))) {
    lines.push(
      "",
      "Vid felanmälan är läsarens påstående ett tips. Gäller frågan bara status, granskning eller förslag, gör inga ändringar.",
      "Utred inom uppdraget utan att fråga om du ska börja. Identifiera sajt, artikel-id och ifrågasatt uppgift. Jämför aktuell artikel och berörd bild med originalkällan och bildtexten. Kontrollera datum, person och plats. Visa belägget om uppgiften stämmer eller redan är rättad.",
      "Om mandatet omfattar rättelse och felet är styrkt, rätta bara felet. Läs tillbaka ändringen och kontrollera berörda kanaler inom uppdraget. Redovisa kort vad du verifierat med länk och vad som återstår.",
      "Vid motstridiga eller otillräckliga belägg, skriv ingen ny sakuppgift. Följ ändå ett uttryckligt beslut från ägaren om avpublicering. Behövs ägarens beslut, förklara osäkerheten, rekommendera en åtgärd och ställ en konkret fråga här i Stringer.",
    );
  }
}
