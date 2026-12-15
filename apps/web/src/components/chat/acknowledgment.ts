import type { Message, Run } from "@redaktionen/shared";

/** The engine returns to the thinking placeholder between tool calls, too. */
export function canAcknowledge(run: Run): boolean {
  return run.trigger === "message" && run.status === "running" && !run.waitingForExchangeId
    && (!run.statusLine?.trim() || /^Tänker\s*(?:…|\.{3})?$/i.test(run.statusLine.trim()));
}

// Use only known names in the UI. Never echo arbitrary text, addresses or credentials.
const services = ["Desk", "Fortnox", "Gmail", "Slack", "CRM", "MCP", "Teams", "Instantly", "Google Drive", "WordPress"]
  .map((name) => ({ name, pattern: new RegExp("\\b" + name + "\\b", "i") }));

// Bound the history used for variation. Newer messages and loading older pages shouldn't
// reshuffle an existing line. No randomness on render or persistent chat state.
function variation(messages: readonly Message[], index: number): number {
  let choice = -1;
  for (let i = Math.max(0, index - 24); i <= index; i++) {
    const message = messages[i]!;
    if (message.senderType !== "user" || message.steered) continue;
    const next = message.id.charCodeAt(message.id.length - 1) % 3;
    choice = next === choice ? (choice + 1) % 3 : next;
  }
  return Math.max(choice, 0);
}

/** A short local reply that can stay in place as the bot changes tools. */
export function acknowledgment(run: Run, messages: readonly Message[]): string | null {
  const index = run.triggerMessageId
    ? messages.findLastIndex((m) => m.id === run.triggerMessageId && m.senderType === "user")
    : -1;
  const q = messages[index]?.text.slice(0, 1500).trim().toLowerCase().replace(/\s+/g, " ") ?? "";
  if (!q || /^(?:hej|tack(?: så mycket)?|ok(?:ej)?|absolut|perfekt|toppen|ja|nej|bra|god morgon)[\s.!?]*$/u.test(q)) return null;

  if (/(?:inte|aldrig) (?:kolla|testa|läs|sök|öppna|kontrollera)|(?:kolla|testa|läs|sök|öppna|kontrollera) inte|^(?:hur funkar|hur fungerar|vad är|sluta|avbryt|pausa)\b/u.test(q)) return null;
  const turn = variation(messages, index);
  const say = (...lines: [string, string, string]) => lines[turn]!;
  const lookup = /kolla|testa|prova|undersök|kontroll|funkar|fungerar|anslut|status|kontakt med|åtkomst|kommer (?:du|vi) åt|har (?:vi|du|det)|finns det/u.test(q);
  const again = /\b(?:igen|nytt försök|fortfarande|en gång till)\b/u.test(q);

  if (lookup && /koppling|anslut|kontakt med|åtkomst|funkar|fungerar|kommer (?:du|vi) åt/u.test(q)) {
    const names = services.filter((s) => s.pattern.test(q));
    if (names.length === 1) {
      const { name } = names[0]!;
      return again
        ? say("Jag testar kopplingen till " + name + " igen.", "Jag kollar om kontakten med " + name + " är tillbaka.", "Jag gör ett nytt försök med " + name + ".")
        : say("Jag testar kopplingen till " + name + ".", "Jag ser om jag kommer åt " + name + ".", "Jag kollar om jag får kontakt med " + name + ".");
    }
    if (/koppling|anslut/u.test(q)) return say("Jag kollar anslutningen.", "Jag ser hur det står till med kopplingen.", "Jag testar om vi får kontakt.");
  }
  const mail = /(?:^|[^\p{L}])(?:e-?post|mejl|mail|inkorg)/u.test(q);
  if (mail && /obesvar|utan svar|väntar på svar|inte (?:har )?(?:fått )?svar|saknar svar/u.test(q)) {
    return say("Jag kollar vilka mejl som väntar på svar.", "Jag går igenom inkorgen och letar efter obesvarade mejl.", "Jag ser efter om något mejl är obesvarat.");
  }
  if (/sammanfatt|summera|kortversion/u.test(q)) return say("Jag plockar ut det viktigaste.", "Jag går igenom det och tar fram huvudpunkterna.", "Jag gör en kort sammanfattning.");
  if (lookup && /kommun(?:en|fullmäktige|styrelsen)|nämnden/u.test(q) && /beslut|beslöt|beslutat/u.test(q)) {
    return say("Jag kollar vad som beslutades.", "Jag letar upp beslutet.", "Jag ser efter vad de kom fram till.");
  }
  if (/artikel|reportage|nyhetstext/u.test(q) && /intressant|vinkel|nyhetsvärde|läsarna/u.test(q)) {
    return say("Jag tittar på vad som berör läsarna mest.", "Jag letar efter en tydligare nyhetsvinkel.", "Jag ser vad vi kan lyfta fram i texten.");
  }
  if (/utkast|formulera|skriv (?:ett|en|om|ihop)/u.test(q)) return say("Jag tar fram ett första förslag.", "Jag skissar på en formulering.", "Jag sätter ihop ett utkast.");
  if (/jämför|skillnaden mellan/u.test(q)) return say("Jag jämför dem.", "Jag går igenom vad som skiljer dem åt.", "Jag ser var de skiljer sig.");
  if (/mejladress|mailadress|e-postadress|saknar (?:mejl|mail|e-post)/u.test(q) && /hitta|leta|ta fram|sök|fyll|komplettera/u.test(q)) return say("Jag letar efter rätt mejladress.", "Jag ser vilka kontaktuppgifter jag kan hitta.", "Jag kollar vad som finns publicerat om kontakten.");
  if (mail && lookup && !/adress|företag|bolag|\bcrm\b/u.test(q)) return say("Jag kollar inkorgen.", "Jag tar en titt på mejlen.", "Jag går igenom mejlen nu.");
  if (/nyhetstips|nyhetsvärde|nyhetsläget|nyhetsuppslag/u.test(q)) return say("Jag letar efter möjliga nyhetsvinklar.", "Jag ser vad som är värt att följa upp.", "Jag tittar efter uppslag för redaktionen.");
  if (lookup && /kalender|inbokat|ledig tid|bokade möten/u.test(q)) return say("Jag tar en titt i kalendern.", "Jag ser vad som är inbokat.", "Jag kollar kalendern.");
  if (/\bcrm\b/u.test(q) && lookup) return say("Jag kollar i CRM.", "Jag ser vad vi har i CRM.", "Jag tar en titt på uppgifterna i CRM.");
  if (/sök på nätet|googla|sök online|källa till|hitta källor/u.test(q)) return say("Jag letar efter källor.", "Jag ser vad jag kan hitta på nätet.", "Jag kollar vad som finns publicerat.");
  if (again && lookup) return say("Jag kollar en gång till.", "Jag gör ett nytt försök.", "Jag tittar på det igen.");
  if (lookup) return say("Låt mig kolla så återkommer jag.", "Jag kollar upp det.", "Jag ser efter direkt.");
  if (/^varför /u.test(q)) return say("Jag tittar på vad det kan bero på.", "Jag går igenom möjliga orsaker.", "Jag kollar vad som kan ligga bakom.");
  // For ambiguous requests let the existing quick model or real progress provide the detail.
  return null;
}
