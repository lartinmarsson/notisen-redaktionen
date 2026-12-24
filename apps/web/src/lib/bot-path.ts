/** /bot/[id] has a shared, entirely client-side page. After a same-page switch
 * the URL, not the last server-rendered route params, identifies the conversation. */
export function botIdInPath(path: string): string | null {
  return /^\/bot\/([^/]+)$/.exec(path)?.[1] ?? null;
}

/** Call only for plain links to the user's own DMs. Let Next handle other
 * pages, deep links, and navigating again to the already active bot. */
export function switchBotChat(id: string): boolean {
  const current = botIdInPath(window.location.pathname);
  if (!current || current === id) return false;
  window.history.pushState(null, "", `/bot/${id}`);
  return true;
}
