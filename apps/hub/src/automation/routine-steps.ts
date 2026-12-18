// Only an explicit addition identifies both a recurring job and an owner-written
// instruction. Neither an earlier model reply nor a tool argument supplies text.
const begin = /^(?:(?:kan du|skulle du kunna|vänligen)\s+)?lägg(?:a)?\s+till\s+(?:(?:ett\s+)?(?:extra\s+|nytt\s+)?steg\s+)?/iu;
const watch = String.raw`(?:i|på|till)\s+(?:(?:den|min|din)\s+)?(?:befintliga\s+|nuvarande\s+)?(?:rutinen|bevakningen|rutin|bevakning)(?=\s|:|$)`;
const leading = new RegExp("^" + watch + "(?:\\s+([^:\\n]{1,102}?))??\\s*(?::|\\s+att\\s+)\\s*([\\s\\S]+)$", "iu");
const trailing = new RegExp("^(.+?)\\s+" + watch + "(?:\\s+(#[\\p{L}\\d_-]+))?[.!]?$", "iu");
const channel = /^(#[\p{L}\d_-]+)\s*:\s*([\s\S]+)$/iu;
export const stepSeparator = "\n\nTillägg: ";

export function routineAddition(source: string) {
  const raw = source.trim().normalize("NFC");
  if (!begin.test(raw) || raw.length > 4000 || /[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(raw)) return;
  const body = raw.replace(begin, "").replace(/^följande\s+/iu, "").replace(/^detta\s+(?=i rutinen:)/iu, "");
  const prefix = leading.exec(body) ?? channel.exec(body);
  const suffix = !prefix && trailing.exec(body);
  if (!prefix && !suffix) return;
  const name = (prefix ? prefix[1] : suffix && suffix[2]) || "";
  const step = (prefix ? prefix[2]! : suffix ? suffix[1]! : "").trim().replace(/\s+/gu, " ");
  if (step.length < 3 || /^(?:inte|inget|ej|kanske|eventuellt|det|detta|det här|samma sak|som ovan)(?:[.!?]?$|\s+(?:än|nu|i stället)\b)/iu.test(step) ||
      /^(?:inte|ej|kanske|eventuellt|hur|varför|ska jag|skulle vi)\s|(?:avbryt|ångra|glöm det|vänta med|lägg inte till|ändra schemat|byt intervall)\b|^["“”>]|[?]$/iu.test(step)) return;
  return { target: name.trim().replace(/^["“”]|["“”]$/gu, ""), step };
}

export function routineSteps(task: string) {
  const [base, ...extra] = task.split(stepSeparator);
  return { base: base!, extra };
}

export function imageStep(step: string) {
  return /(?:bild|foto)/iu.test(step) && /(?:gransk|kolla|kontroll|bedöm|undersök|jämför|leta|sök|hitta)/iu.test(step);
}

// Extra checks may refine review of incoming comments. They cannot change
// the channel, notification rules or Lalle's separate moderation grant.
export function socialCheck(step: string) {
  return /(?:gransk|kolla|kontroll|bedöm|undersök|jämför|leta|sök|hitta|uppmärksamma|notera)/iu.test(step) &&
    !/(?:#|slack|lalle|moderera|dölj|dölja|radera|publicera|ta bort|byt ut|byt bild|skicka|avisera|meddela|svara|rapportera|ändra|varje timme)/iu.test(step);
}
