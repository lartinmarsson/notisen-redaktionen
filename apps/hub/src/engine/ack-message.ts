import { isSensitive } from "../services/sensitive.js";

type Options = readonly [string, string, string];
// A slow first token is not evidence that there is a job to do. Opt in on
// requests for work or current data. Leave ordinary conversation to the bot.
const action = /^(?:kolla|kontrollera|testa|sök|leta|hitta|undersök|ta (?:fram|reda på)|hämta|gå igenom|granska|jämför|sammanfatta|summera|analysera|räkna|gör en plan|planera|skriv (?:en|ett|om|ihop)|skapa|sätt(?:a)? upp|lägg(?:a)? (?:in|upp|till)|uppdatera|publicera|ladda upp|följ upp|check|search|find|look up|research|draft|summarize|compare)(?!\p{L})/u;
const lookup = /^(?:har (?:vi|det)|finns det|vilka|hur många|hur gick|vad (?:finns|har)|när (?:är|har)|kommer (?:du|vi) åt|fungerar|funkar|hur kan vi (?:fånga upp|bevaka|följa upp))\s/u;
const liveData = /(?:inkorg|mejl|mail|e-?post|kalender|inbokat|nyhetsläget|nyhetstips|felanmäl|koppling|anslutning|försäljning|\bcrm\b|obesvar|bildbibliotek)/u;

export function wantsReceipt(text: string): boolean {
  const q = text.slice(0, 1500).toLocaleLowerCase("sv").trim().replace(/\s+/gu, " ")
    .replace(/^(?:hej|tack|okej|ok|bra|ja|snälla|please)[,!. ]+/, "");
  const request = q.replace(/^(?:(?:kan|skulle|vill) du(?: kunna)?|jag (?:vill|hade velat) att du(?: kan)?|(?:could|can) you) (?:gärna |please )?/u, "");
  if (/^(?:\p{L}+ ){0,3}(?:inte|aldrig)(?!\p{L})/u.test(request)) return false;
  return action.test(request) || (lookup.test(q) && liveData.test(q)) || /^vad hände (?:i ?går|i ?dag|i natt)/u.test(q);
}

// Only write a short first-person intention to the conversation. Discard
// statuses, answers, sensitive values, links and suggestions of completed work.
function personalLine(line?: string): string | null {
  if (!line) return null;
  const text = line.replace(/[\s….!]+$/u, "");
  if (text.length < 10 || text.length > 80 || isSensitive(text) ||
      /[^\p{L}\p{M} ,–-]|(?:^| )(?:redan|skickar|publicerar|raderar|betalar|godkänner|klar|klart|färdig)(?: |$)/iu.test(text) ||
      /(?: och| i| om| för| att| till| med| på| hur| som| eller| vad| vilka| den| det här|[,–-])$/iu.test(text)) return null;
  const rest = text.replace(/^(?:okej, |absolut, )?jag /iu, "");
  if (!/^(?:kollar|tittar|undersöker|tar|går|letar|ser|kontrollerar|läser|jämför|sammanfattar|räknar|söker|skissar|granskar|testar|samlar|följer|gör|plockar|skriver) /iu.test(rest)) return null;
  const prefix = /^okej,/iu.test(text) ? "Okej, jag " : /^absolut,/iu.test(text) ? "Absolut, jag " : "Jag ";
  return prefix + rest[0]!.toLocaleLowerCase("sv") + rest.slice(1) + ".";
}

const services = ["Desk", "Fortnox", "Gmail", "Slack", "CRM", "Teams", "Instantly", "Google Drive", "WordPress", "Relay"]
  .map(name => ({ name, pattern: new RegExp("\\b" + name + "\\b", "i") }));

// No extra call or verbatim echo of the user's text. These also work for
// single-model bots and while a classification is still in flight.
function localOptions(text: string): Options | null {
  const q = text.slice(0, 1500).toLocaleLowerCase("sv").trim().replace(/\s+/gu, " ");
  if (/(?:inte|aldrig) (?:kolla|testa|läs|sök|öppna|kontrollera)|(?:kolla|testa|läs|sök|öppna|kontrollera) inte/u.test(q)) {
    return ["Jag går igenom det du skrev.", "Okej, jag tänker igenom det.", "Jag ser hur vi kan gå vidare."];
  }
  if (/felanmäl/u.test(q)) return [
    "Okej, jag kollar hur vi kan fånga upp felanmälningarna.",
    "Jag tittar på hur vi kan ta hand om felanmälningarna.",
    "Jag ser hur vi kan följa upp felanmälningarna.",
  ];
  if (/koppling|anslut|kontakt med|åtkomst|funkar|fungerar|kommer (?:du|vi) åt/u.test(q)) {
    const matches = services.filter(s => s.pattern.test(q));
    if (matches.length === 1) {
      const name = matches[0]!.name;
      return /igen|nytt försök|fortfarande|en gång till/u.test(q)
        ? ["Jag testar kopplingen till " + name + " igen.", "Jag kollar om kontakten med " + name + " är tillbaka.", "Jag gör ett nytt försök med " + name + "."]
        : ["Jag testar kopplingen till " + name + ".", "Jag ser om jag kommer åt " + name + ".", "Jag kollar om jag får kontakt med " + name + "."];
    }
    if (/koppling|anslut/u.test(q)) return ["Jag kollar anslutningen.", "Jag ser hur det står till med kopplingen.", "Jag testar om vi får kontakt."];
  }
  const mail = /(?:^|[^\p{L}])(?:e-?post|mejl|mail|inkorg)/u.test(q);
  if (mail && /obesvar|utan svar|väntar på svar|inte (?:har )?(?:fått )?svar|saknar svar/u.test(q)) {
    return ["Jag kollar vilka mejl som väntar på svar.", "Jag går igenom inkorgen och letar efter obesvarade mejl.", "Jag ser efter om något mejl är obesvarat."];
  }
  if (/sammanfatt|summera|kortversion/u.test(q)) return ["Jag plockar ut det viktigaste.", "Jag går igenom det och tar fram huvudpunkterna.", "Jag gör en kort sammanfattning."];
  if (/kommun(?:en|fullmäktige|styrelsen)|nämnden/u.test(q) && /beslut|beslöt|beslutat/u.test(q)) {
    return ["Jag kollar vad som beslutades.", "Jag letar upp beslutet.", "Jag ser efter vad de kom fram till."];
  }
  if (/artikel|reportage|nyhetstext/u.test(q) && /intressant|vinkel|nyhetsvärde|läsarna/u.test(q)) {
    return ["Jag tittar på vad som berör läsarna mest.", "Jag letar efter en tydligare nyhetsvinkel.", "Jag ser vad vi kan lyfta fram i texten."];
  }
  if (/utkast|formulera|skriv (?:ett|en|om|ihop)/u.test(q)) return ["Jag tar fram ett första förslag.", "Jag skissar på en formulering.", "Jag sätter ihop ett utkast."];
  if (/jämför|skillnaden mellan/u.test(q)) return ["Jag jämför dem.", "Jag går igenom vad som skiljer dem åt.", "Jag ser var de skiljer sig."];
  if (/mejladress|mailadress|e-postadress|saknar (?:mejl|mail|e-post)/u.test(q) && /hitta|leta|ta fram|sök|fyll|komplettera/u.test(q)) {
    return ["Jag letar efter rätt mejladress.", "Jag ser vilka kontaktuppgifter jag kan hitta.", "Jag kollar vad som finns publicerat om kontakten."];
  }
  if (mail && !/adress|företag|bolag|\bcrm\b/u.test(q)) return ["Jag kollar inkorgen.", "Jag tar en titt på mejlen.", "Jag går igenom mejlen nu."];
  if (/nyhetstips|nyhetsvärde|nyhetsläget|nyhetsuppslag/u.test(q)) return ["Jag letar efter möjliga nyhetsvinklar.", "Jag ser vad som är värt att följa upp.", "Jag tittar efter uppslag för redaktionen."];
  if (/kalender|inbokat|ledig tid|bokade möten/u.test(q)) return ["Jag tar en titt i kalendern.", "Jag ser vad som är inbokat.", "Jag kollar kalendern."];
  if (/\bcrm\b/u.test(q)) return ["Jag kollar i CRM.", "Jag ser vad vi har i CRM.", "Jag tar en titt på uppgifterna i CRM."];
  if (/sök på nätet|googla|sök online|källa till|hitta källor/u.test(q)) return ["Jag letar efter källor.", "Jag ser vad jag kan hitta på nätet.", "Jag kollar vad som finns publicerat."];
  return null;
}

/** Only use a standalone light-model call when there is no topical line locally. */
export function needsAckModel(task: string): boolean {
  return wantsReceipt(task) && !localOptions(task);
}

export function receiptText(task: string, line: string | undefined, previous: string | null, seed: string): string | null {
  const candidate = personalLine(line);
  if (candidate && candidate !== previous && !/^(?:(?:okej|absolut), )?jag (?:kollar(?: upp)?|går igenom|tittar på|undersöker|tar en titt på) (?:det|detta|saken)(?: nu| direkt)?\.$/iu.test(candidate)) return candidate;
  const options = localOptions(task);
  if (!options) return null;
  const index = seed.charCodeAt(0) % options.length;
  return options[index] === previous ? options[(index + 1) % options.length]! : options[index]!;
}
