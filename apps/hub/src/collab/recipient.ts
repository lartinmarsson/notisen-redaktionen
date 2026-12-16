import { safeName } from "../engine/prompt.js";

type DirectoryBot = { name: string; label: string | null };

export function directoryName(bot: DirectoryBot) {
  const name = safeName(bot.name);
  if (!bot.label) return name;
  const label = safeName(bot.label);
  return name + " (" + (label.length > 60 ? label.slice(0, 59) + "…" : label) + ")";
}

function key(text: string) {
  return text.normalize("NFC").trim().replace(/\s+/gu, " ").replace(/ [–—] /gu, " - ").toLocaleLowerCase("sv");
}

// Only exact aliases of the bot in the owner's team. Never use a partial word
// or a role on its own. The caller checks for ambiguous recipients or pins an id.
export function ownRecipient(bot: DirectoryBot, raw: string): boolean {
  const name = key(bot.name);
  const short = name.split(" - ", 1)[0]!;
  const wanted = key(raw);
  return !!wanted && (wanted === name || wanted === short || wanted === key(directoryName(bot)) ||
    (short !== name && wanted === key(directoryName({ name: short, label: bot.label }))));
}
