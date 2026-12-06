/**
 * M6 step B: text between the hub's Markdown and Slack's own format ("mrkdwn").
 */

/** Slack's three escaped characters (only in plain text, never inside our own <…> links). */
function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The bot's Markdown answer as Slack mrkdwn (X-03): **fet** → *fet*, *kursiv* → _kursiv_, ~~struken~~ →
 * ~struken~, [text](url) → <url|text>, rubriker → fet rad, punktlistor → •. Code blocks and inline code
 * are kept as they are (Slack uses the same backticks).
 */
export function markdownToMrkdwn(md: string): string {
  const parts = md.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part.startsWith("```") ? part.replace(/^```[a-zA-Z0-9_-]*\n/, "```\n") : part;
      let t = escapeSlack(part);
      // Links first (their text may hold emphasis); the url keeps its own characters.
      const links: string[] = [];
      t = t.replace(/!?\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, url: string) => {
        links.push(`<${url.replace(/&amp;/g, "&")}|${label.replace(/\|/g, "¦")}>`);
        return `\u0002${links.length - 1}\u0002`;
      });
      t = t
        .split("\n")
        .map((line) => {
          const h = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
          if (h) return `\u0001${h[1]!.replace(/\*\*/g, "")}\u0001`;
          return line.replace(/^(\s*)[-*+]\s+/, "$1• ");
        })
        .join("\n");
      t = t.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "\u0001$1\u0001").replace(/__(?=\S)([\s\S]*?\S)__/g, "\u0001$1\u0001");
      t = t.replace(/(^|[^*\w])\*(?=\S)([^*\n]*?\S)\*(?![*\w])/g, "$1_$2_");
      t = t.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "~$1~");
      t = t.replace(/\u0001/g, "*");
      return t.replace(/\u0002(\d+)\u0002/g, (_m, n: string) => links[Number(n)]!);
    })
    .join("");
}

/**
 * Slack's text as plain text for the model and the hub's copy: <@U…> → @Namn, <#C…|namn> → #namn,
 * <url|text> → text (url), <!here> → @here, and the escaped characters back.
 */
export function slackToPlain(text: string, names: (userId: string) => string | undefined): string {
  return text
    .replace(/<@([UWB][A-Z0-9]+)(?:\|([^>]+))?>/g, (_m, id: string, label?: string) => `@${names(id) ?? label ?? id}`)
    .replace(/<#([CG][A-Z0-9]+)(?:\|([^>]*))?>/g, (_m, id: string, label?: string) => `#${label || id}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, "@$1")
    .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]+))?>/g, (_m, label?: string) => label ?? "@grupp")
    .replace(/<(mailto:)?([^>|\s]+)\|([^>]+)>/g, (_m, _mail: string | undefined, url: string, label: string) =>
      label === url ? url : `${label} (${url})`,
    )
    .replace(/<((?:https?|mailto):[^>\s]+)>/g, (_m, url: string) => url.replace(/^mailto:/, ""))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/** The user ids mentioned in a Slack text (<@U…>). */
export function mentionedIds(text: string): string[] {
  return [...text.matchAll(/<@([UWB][A-Z0-9]+)(?:\|[^>]+)?>/g)].map((m) => m[1]!);
}

/** A short title from the first message. */
export function titleOf(text: string): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > 80 ? `${t.slice(0, 79)}…` : t || "(tomt meddelande)";
}
