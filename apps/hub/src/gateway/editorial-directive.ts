// Only the entire, current owner message can be a directive. The caller still
// authenticates the author and binds one action to a run, connector and target.
type EditorialDirective = "publish" | "upload" | "edit" | "cancel" | null;

// A qualified, quoted or conflicting instruction must not revive a previous
// command. Ordinary context (e.g. a photo credit) is neutral. These patterns
// can only withdraw authority, never grant it.
const withdrawal = /(?<!\p{L})(?:nej|inte|ej|aldrig|inget|ingen|ingenting|avbryt|stop(?:p|pa)?|vänta|avvakta|pausa|ångra|ångrar|glöm|strunta|låt bli|håll inne|hejda|ändrat mig|dra tillbaka|istället|i stället|först|senare|utkast|godkänn\p{L}*)(?!\p{L})/u;
const instruction = /(?<!\p{L})(?:(?:av)?publicer\p{L}*|(?:upp)?ladda\p{L}*|lägg\p{L}*|uppdater\p{L}*|ändr\p{L}*|skicka\p{L}*|länka\p{L}*|mejla\p{L}*|maila\p{L}*|dela|radera|ta bort|spara|byt|flytta)(?!\p{L})/u;

export function editorialDirective(text: string): EditorialDirective {
  // Keep line breaks, quotes, markdown, invisible characters and punctuation
  // intact. Never extract a command from a longer message or a pasted block.
  if (text.length > 160) return "cancel";
  const line = text.normalize("NFC").toLocaleLowerCase("sv").replace(/ +/g, " ").replace(/^ | $/g, "");
  const request = /^(?:(kan du(?: snälla)?|snälla) )?([a-zåäö ]+?)(?:,? tack)?([.!?]?)$/u.exec(line);
  const canYou = request?.[1]?.startsWith("kan du");
  if (request && (request[3] !== "?" || canYou)) {
    const body = request[2]!.replace(/ nu$/, "");
    // The only permitted additional phrase asks for the link back in this
    // same conversation. It never authorizes sending a message elsewhere.
    if (
      /^publicera (?:den här artikeln|artikeln|den)$/.test(body) ||
      body === "publicera och länka mig artikeln" ||
      /^publicera(?: den här artikeln| artikeln| den)? och (?:länka mig|skicka länken till mig)$/.test(body)
    ) return "publish";
    if (/^ladda upp (?:den här )?bilden(?: (?:via|till) bild notisen)?$/.test(body)) return "upload";
    if (/^(?:uppdatera|ändra) (?:den här )?artikeln$/.test(body)) return "edit";
    const insert = /^(lägg|lägga) (?:in|till) (?:den här )?bilden i artikeln$/.exec(body);
    if (insert?.[1] === (canYou ? "lägga" : "lägg")) return "edit";
  }
  return withdrawal.test(line) || instruction.test(line) ? "cancel" : null;
}
