// Only an imperative about the older of two posts. The caller must authenticate
// the owner and verify the pair in Relay, even when the owner names a page.
const command = /^(?:snälla |jag vill att du )?(?:avpublicera|radera|(?:ta|plocka) (?:bort|ned|ner)) /u;
const older = /^(?:det (?:gamla|äldre)|(?:(?:det|den) )?(?:gamla|äldre) (?:(?:facebook|fb)[ -]?)?(?:inlägget|posten))(?: då)?$/u;
const page = / (?:på|från) (?:(notisen|[a-zåäö0-9][a-zåäö0-9-]{0,55}(?:nytt|direkt|idag))s? )?(?:facebook|fb)(?:sida|[ -]sida)?$/u;
// Permit this specific explanation, including the observed typo. Never strip
// arbitrary text after "så", "och" or "inte" from a destructive instruction.
const reason = /(?: och behåll det nya(?: inlägget)?| så vi inte har (?:(?:dubbla|udbbla)(?: inlägg)?|dubbletter|dubletter))$/u;

export function olderDuplicateRequest(text: string): { type: "older"; value: string } | null {
  if (text.length > 200 || /[\p{C}\p{Zl}\p{Zp}]/u.test(text)) return null;
  const line = text.normalize("NFC").toLocaleLowerCase("sv").trim().replace(/ +/g, " ").replace(/[.!]+$/, "");
  const order = command.exec(line);
  if (!order) return null;
  const what = line.slice(order[0].length).replace(/(?:,? tack| nu| direkt)$/u, "").replace(reason, "");
  const named = page.exec(what);
  if (!older.test(named ? what.slice(0, named.index) : what)) return null;
  const value = (named?.[1] ?? "").normalize("NFD").replace(/\p{M}/gu, "");
  return { type: "older", value };
}
