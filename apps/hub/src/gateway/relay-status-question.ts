// Read-only intent, never permission to remove anything. Match the entire message so
// a quote, a second request or a different object cannot turn into a post lookup.
export type StatusSubject = { article: string; id?: string } | { article?: never; id: string };

// An explicit target in this question takes precedence over every historical case.
export function relayQuestionTarget(text: string): { subject?: StatusSubject } | null {
  if (text.length > 700 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return null;
  const normal = text.normalize("NFC").trim().replace(/ +/g, " ");
  const target = / (?:för (?:artikeln )?)?(?:(?:med )?relay[ -]?id:? ([a-f0-9]{24})|(https:\/\/(?:www\.)?[a-z0-9-]+\.se\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+-\d+)\/?)[?!.]*$/iu.exec(normal);
  if (!target) return isQuestion(normal) ? {} : null;
  if (!isQuestion(normal.slice(0, target.index).replace(/:$/, ""))) return null;
  return { subject: target[1] ? { id: target[1].toLowerCase() } : { article: target[2]! } };
}

export function relayStatusQuestion(text: string): boolean {
  return relayQuestionTarget(text) !== null;
}

function isQuestion(text: string): boolean {
  if (text.length > 180 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return false;
  const line = text.normalize("NFC").toLocaleLowerCase("sv").trim().replace(/ +/g, " ").replace(/[?!.]+$/, "").trim();
  const post = line
    .replace(/\b(?:facebook|fb)[ -]?(inlägget|posten)\b/u, "$1")
    .replace(/ (?:på|från) (?:facebook|fb)(?= |$)/u, "");
  if (post === line) return false;
  if (/^(?:ser du att |kan du se om )det (?:här )?inlägget finns om (?:den|den här) artikeln$/u.test(post)) return true;

  // The platform may precede or follow the state, e.g. "är inlägget på FB borta?"
  const question = post
    .replace(/ (?:även|också|oxå|nu|redan|än|ännu|fortfarande|alltjämt)(?= |$)/gu, "")
    .replace(/\b(?:det här inlägget|den här posten|inlägget|posten|artikeln|den|det)\b/gu, "det")
    .replace(/\b(?:du|ni|vi|rille|ralle|han|hon)\b/gu, "du");
  if (/^har du (?:(?:tagit|plockat) (?:bort|ner|ned)|avpublicerat|raderat)(?: det)?$/u.test(question)) return true;
  if (/^(?:(?:tog|plockade) du (?:bort|ner|ned)|(?:avpublicerade|raderade) du)(?: det)?$/u.test(question)) return true;
  if (/^har det (?:tagits (?:bort|ner|ned)|plockats (?:bort|ner|ned)|avpublicerats|raderats)$/u.test(question)) return true;
  const state = question.replace(/^(?:kan du )?(?:kolla|kontrollera|se|bekräfta) om det (är|ligger|finns|syns) /u, "$1 det ");
  return /^(?:är det|blev det|har det blivit) (?:borta|borttage[nt]|nedtage[nt]|nertage[nt]|avpublicera[dt]|radera[dt]|bortplocka[dt])$/u.test(state)
    || /^(?:är|ligger|finns|syns) det (?:kvar|uppe|publicera[dt])$/u.test(state)
    || (/ fortfarande\b/u.test(post) && /^(?:är|ligger|finns|syns) det$/u.test(state));
}
