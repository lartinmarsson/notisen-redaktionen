/** A short burst is measured from the first notification, never extended indefinitely. */
export const RELAY_BURST_MS = 120_000;

export type RelayPreview = {
  sender: string | null;
  images: (string | null)[];
  entries: { text: string; attachments: { label: string; image?: number }[]; createdAt: string }[];
};

export function relayNoticeText(label: string, url: string, count = 1): string {
  const amount = count === 1 ? "ett nytt privat meddelande" : count + " nya privata meddelanden";
  return "**" + label + "** har fått " + amount + " på Facebook. [Öppna i Relay](" + url + ")";
}

/** Match only the complete server-generated format, including the exact thread URL.
 * The singular form also covers notifications stored before grouping was introduced. */
export function parseRelayNotice(text: string) {
  const match = /^\*\*([\p{L}\p{M}\p{N} &-]{1,100})\*\* har fått (?:ett nytt privat meddelande|([1-9]\d{0,7}) nya privata meddelanden) på Facebook\. \[Öppna i Relay\]\((https:\/\/relay\.notisen\.se\/status\/inkorg\/tradar\/(?:[a-zA-Z0-9_-]|%3A)+)\)$/u.exec(text);
  if (!match) return null;
  return { label: match[1]!, url: match[3]!, count: Number(match[2] ?? 1) };
}
