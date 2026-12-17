// Only use a HUB page name when it matches the verified article's hostname.
// The display label is separate from the URL used for lookup and verification.
function pageName(url: string, siteName?: string) {
  const name = siteName?.trim().replace(/\.se$/iu, "");
  if (!name || !/^[\p{L}\d][\p{L}\d -]{0,55}$/u.test(name) || !URL.canParse(url)) return null;
  const slug = name.normalize("NFD").replace(/[\p{M} ]/gu, "").toLowerCase();
  return slug + ".se" === new URL(url).hostname.replace(/^www\./u, "") ? name : null;
}

export function facebookLink(link: unknown, articleUrl: string, siteName?: string) {
  if (typeof link !== "string" ||
      !/^https:\/\/(?:www\.)?facebook\.com\/\d+\/posts\/(?:\d+|pfbid[a-zA-Z0-9]{1,180})\/?$/u.test(link)) return null;
  const page = pageName(articleUrl, siteName);
  const label = page ? page + (/[sxz]$/iu.test(page) ? "" : "s") + " FB-inlägg" : "Facebookinlägget";
  return "[" + label + "](" + link + ")";
}

export const sourceLink = (url: string) => /^https:\/\/[a-z0-9.-]+\/[^\s<>()\[\]\\]*$/iu.test(url) && URL.canParse(url);

export function articleLink(a: { url: string; siteName: string; title: string; externalId: string }) {
  const fallback = /^\d+$/u.test(a.externalId) ? "Artikel " + a.externalId : "Artikel";
  if (!sourceLink(a.url)) return fallback;
  const page = pageName(a.url, a.siteName);
  const site = page ? page + ".se" : new URL(a.url).hostname.replace(/^www\./u, "");
  const title = a.title.trim().replace(/ +/gu, " ");
  const safe = /^[\p{L}\p{M}\d ,.!?%:’'“”"–—-]+$/u.test(title);
  const subject = title.length <= 60 ? title : title.slice(0, 60).replace(/ +\S*$/u, "") + "…";
  return "[" + site + " – " + (safe ? subject : fallback) + "](" + a.url + ")";
}
