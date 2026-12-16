type Row = Record<string, unknown>;
const object = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const limit = 10;
const maxPages = 80;

// Keep the entire article path. Matching a title, an article number or a hostname alone is unsafe.
function canonical(url: string) {
  const match = /^https:\/\/(?:www\.)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.se(\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+-\d+)\/?(?:\?([^#\s]+))?$/i.exec(url);
  if (!match) return null;
  for (const key of new URLSearchParams(match[3]).keys()) {
    if (!/^(?:utm_[a-z0-9_]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid)$/i.test(key)) return null;
  }
  return { slug: match[1]!.toLowerCase(), path: match[2]! };
}

// Read the whole URL token, including its query. Never extract an article
// embedded inside a redirect URL, or drop a second URL before a full stop.
function proseLinks(text: string) {
  const urls = text.match(/(?<![^\s(<\["'“”‘’])https?:\/\/\S+/gi) ?? [];
  return urls.map(url => url.replace(/[.,!?;:)\]>"'“”‘’]+$/u, ""));
}

export function canonicalArticle(url: string): string | null {
  const parsed = canonical(url);
  return parsed ? "https://" + parsed.slug + ".se" + parsed.path : null;
}

/** Unrecognized article parameters make the reference ambiguous. Do not
 * silently fall back to another link in the message or an older receipt. */
export function articleLinks(text: string): string[] | null {
  const links = new Set<string>();
  for (const raw of proseLinks(text)) {
    if (!/^https?:\/\/(?:www\.)?[a-z0-9-]+\.se\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+-\d+/i.test(raw)) continue;
    const url = canonicalArticle(raw);
    if (!url || /https?:\/\//i.test(raw.slice(8))) return null;
    links.add(url);
  }
  return [...links];
}

// Conflicting links on a possible match also prevent a different post from appearing unique.
function articleMatch(post: Row, item: Row, target: NonNullable<ReturnType<typeof canonical>>): boolean | null {
  if (typeof item.platform !== "string" || !item.platform.trim()) return null;
  if (item.platform !== "facebook") return false;
  const slug = object(item.accountId) ? item.accountId.slug : null;
  if (typeof slug !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(slug)) return null;
  if (slug !== target.slug) return false;
  const links: string[] = [];
  let ambiguous = false;
  if (typeof post.link === "string" && post.link.trim()) links.push(post.link.trim());
  const itemComment = object(item.platformSpecificData) ? item.platformSpecificData.firstComment : null;
  for (const comment of [itemComment, post.firstComment]) {
    if (typeof comment !== "string") continue;
    const urls = proseLinks(comment);
    if (urls.length > 1) ambiguous = true;
    links.push(...urls);
  }
  const matches = links.filter(link => {
    const actual = canonical(link);
    return actual?.slug === target.slug && actual.path === target.path;
  });
  if (!matches.length) return false;
  return ambiguous || matches.length !== links.length ? null : true;
}

/** Only explicit link fields on the matching Facebook page can identify a post. */
export function hasRelayArticle(post: Row, item: Row, article: string): boolean {
  const target = canonical(article);
  return !!target && articleMatch(post, item, target) === true;
}

/** Read the whole account, including cancelled posts. Never expose a candidate from a partial scan. */
export async function findRelayPosts(article: string, read: (args: Row) => Promise<unknown>):
  Promise<{ complete: boolean; ids: string[]; checked: number }> {
  const target = canonical(article);
  const seen = new Set<string>();
  const incomplete = () => ({ complete: false, ids: [], checked: seen.size });
  if (!target) return incomplete();
  const ids: string[] = [];
  let total: number | undefined;
  for (let page = 1; page <= maxPages; page++) {
    let result: unknown;
    try { result = await read({ full: true, accountId: target.slug, sortBy: "scheduled-asc", page, limit }); }
    catch { return incomplete(); }
    if (!object(result) || result.error || result.truncated || result.success === false || result.ok === false ||
        !object(result.pagination) || !Array.isArray(result.posts)) return incomplete();
    const meta = result.pagination;
    if (meta.page !== page || meta.limit !== limit || typeof meta.total !== "number" ||
        !Number.isSafeInteger(meta.total) || meta.total < 0 || meta.total > maxPages * limit ||
        (total !== undefined && meta.total !== total)) return incomplete();
    total = meta.total;
    const pages = Math.ceil(total / limit);
    if ((meta.pages !== pages && !(total === 0 && meta.pages === 1)) ||
        result.posts.length !== Math.min(limit, total - seen.size)) return incomplete();

    for (const post of result.posts) {
      if (!object(post) || !Array.isArray(post.platforms) || !post.platforms.length) return incomplete();
      const id = post.id ?? post._id;
      if (typeof id !== "string" || !/^[a-f0-9]{24}$/.test(id) ||
          (post._id !== undefined && post._id !== id) || seen.has(id)) return incomplete();
      for (const item of post.platforms) {
        if (!object(item)) return incomplete();
        const match = articleMatch(post, item, target);
        if (match === false) continue;
        if (match === null || post.platforms.length !== 1 || ids.length) return incomplete();
        ids.push(id);
      }
      seen.add(id);
    }
    if (page >= pages) return seen.size === total ? { complete: true, ids, checked: seen.size } : incomplete();
  }
  return incomplete();
}
