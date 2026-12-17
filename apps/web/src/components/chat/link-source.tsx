import { Globe2 } from "lucide-react";
import { BRAND_ICONS } from "../connectors/brand-icons";

type Source = { icon: "facebook" | "web" | "slack" | "gmail" | "google-drive" | "local" | "notisen"; label?: string; initial?: string };

// Use the destination, never the model's label, to identify a service. Nothing
// in this module contacts a linked site, a metadata service or a favicon CDN.
const facebookHosts = new Set(["facebook.com", "www.facebook.com", "m.facebook.com", "web.facebook.com", "mbasic.facebook.com"]);
const suffixes: Record<string, string> = { nytt: "Nytt", direkt: "Direkt", idag: "Idag" };

function localName(slug: string) {
  const parts = /^([a-zåäö]{2,36})(nytt|direkt|idag)$/iu.exec(slug);
  if (!parts) return;
  const town = parts[1]!;
  return town[0]!.toUpperCase() + town.slice(1) + suffixes[parts[2]!.toLowerCase()];
}

function articleTopic(path: string) {
  const segment = path.split("/").filter(Boolean).at(-1);
  if (!segment) return;
  let title: string;
  try { title = decodeURIComponent(segment).replace(/-\d{6,}$/, ""); } catch { return; }
  // Only use readable article slugs. Never guess a subject from an opaque ID.
  if (title.length > 150 || !/^\p{L}[\p{L}\d]*(?:-[\p{L}\d]+)+$/u.test(title)) return;
  const words = title.replaceAll("-", " ");
  const topic = words.length > 66 ? words.slice(0, 64).replace(/ \S*$/, "") + "…" : words;
  return topic[0]!.toUpperCase() + topic.slice(1);
}

function isBareLink(text: string | undefined, url: URL) {
  if (!text || !/^(?:https?:\/\/|www\.)/iu.test(text)) return false;
  // Markdown normalizes UTF-8 paths, and GFM adds a scheme for www addresses.
  try { return new URL(/^www\./iu.test(text) ? "http://" + text : text).href === url.href; }
  catch { return false; }
}

type LinkContext = { text: string; offset?: number };

// Older answers sometimes used the literal template "Sidans FB-inlägg".
// For numeric page IDs use only an explicit page reference next to this link.
// Never borrow a page from a different message, a hidden URL or a mixed report.
function nearbyPage(context?: LinkContext) {
  if (!context?.offset) return;
  const before = context.text.slice(Math.max(0, context.offset - 300), context.offset)
    .trimEnd().split(/\r?\n\s*\r?\n/).at(-1)?.replace(/\*\*/g, "");
  if (!before || /:\/\/|[\x60<>@]/u.test(before)) return;
  const sites = new Set<string>();
  let explicit = false;
  for (const match of before.matchAll(/(?<![\p{L}\d._/-])(notisen|[a-zåäö]{2,36}(?:nytt|direkt|idag))(s|\.se)?(?![\p{L}\d_/-]|\.\w)/giu)) {
    const slug = match[1]!.toLowerCase();
    const name = slug === "notisen" ? "Notisen" : localName(slug);
    if (!name) continue;
    sites.add(name);
    const suffix = match[2]?.toLowerCase();
    const after = before.slice(match.index + match[0].length);
    if (suffix === "s" && /^ (?:sida|(?:facebook|fb)[ -]?sida)\b/iu.test(after)) explicit = true;
    if (suffix === ".se" && /\bpå $/iu.test(before.slice(0, match.index))) explicit = true;
  }
  return explicit && sites.size === 1 ? [...sites][0] : undefined;
}

export function linkSource(href: string | undefined, children: React.ReactNode, compact: boolean, context?: LinkContext): Source | undefined {
  if (!href || !/^https?:\/\//i.test(href)) return;
  let url: URL;
  try { url = new URL(href); } catch { return; }
  const host = url.hostname;
  const text = typeof children === "string" ? children : undefined;
  const bare = text === href || isBareLink(text, url);
  const other: Source = { icon: "web", label: bare && compact && href.length >= 45 ? url.host : undefined };
  if (url.username || url.password || url.port) return other;
  if (facebookHosts.has(host)) {
    const comment = url.searchParams.has("comment_id") || url.searchParams.has("reply_comment_id");
    const post = /^\/([^/]+)\/posts\/[^/]+/i.exec(url.pathname);
    const page = post && localName(post[1]!);
    if (text && /^(?:sidans )?(?:fb|facebook)[ -]?inlägg(?:et)?$/iu.test(text.trim())) {
      if (comment) return { icon: "facebook", label: "Facebook-kommentar" };
      const handle = post?.[1]?.toLowerCase();
      const site = handle && (/^\d+$/.test(handle) ? nearbyPage(context)
        : /^(?:notisen)(?:\.se)?$/.test(handle) ? "Notisen" : localName(handle));
      return { icon: "facebook", label: site ? site + ".se – FB-inlägg" : "Facebook-inlägg" };
    }
    const label = comment ? "Facebook-kommentar" : page ? page + "s FB-inlägg"
      : post || url.searchParams.has("story_fbid") || /^\/(?:share\/p|groups\/[^/]+\/posts)\//i.test(url.pathname)
        ? "Facebook-inlägg" : "Facebook";
    return { icon: "facebook", label: bare ? label : undefined };
  }
  if (host === "slack.com" || host.endsWith(".slack.com")) {
    return { icon: "slack", label: bare ? (/^\/archives\/[^/]+\/p\d+/.test(url.pathname) ? "Slack-meddelande" : "Slack") : undefined };
  }
  if (host === "mail.google.com") return { icon: "gmail", label: bare ? "Gmail" : undefined };
  if (host === "drive.google.com") return { icon: "google-drive", label: bare ? "Google Drive" : undefined };
  const site = /^(?:www\.)?([a-z]+)\.se$/i.exec(host)?.[1];
  const name = site === "notisen" ? "Notisen" : site && localName(site);
  if (!name) return other;
  const domain = name + ".se";
  const topic = articleTopic(url.pathname);
  const supplied = text?.trim();
  let label: string | undefined;
  if (bare) label = topic ? domain + " – " + topic : domain;
  else if (topic && supplied) {
    // The verified headline takes precedence over a possibly stale URL slug.
    // "MalmöDirekt" and "malmodirekt.se" describe the same publication.
    const folded = supplied.normalize("NFD").replace(/[\p{M} ]/gu, "").toLowerCase();
    if (/^(?:(?:visa|läs|öppna) )?artikeln$/iu.test(supplied)) label = domain + " – " + topic;
    else if (!folded.includes(name.toLowerCase())) label = domain + " – " + supplied;
  }
  return { icon: site === "notisen" ? "notisen" : "local", initial: name[0], label };
}

export function LinkIcon({ icon, initial }: Source) {
  const props = { "data-link-icon": icon, "aria-hidden": true, focusable: false, width: "1em", height: "1em" } as const;
  if (icon === "facebook") return (
    <svg {...props} viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="12" fill="#1877f2" />
      <path fill="white" d="M13.9 23.85v-8.6h2.9l.56-3.54H13.9V9.4c0-1.02.5-2 2.04-2h1.57V4.38a19 19 0 0 0-2.8-.24c-2.87 0-4.68 1.74-4.68 4.86v2.71H7v3.54h3.03v8.59a12 12 0 0 0 3.87.01Z" />
    </svg>
  );
  if (icon === "notisen") return (
    <svg {...props} viewBox="0 0 100 112">
      <path fill="#D42A24" d="M14 0 H86 A14 14 0 0 1 100 14 V78 A14 14 0 0 1 86 92 H44 L22 112 V92 H14 A14 14 0 0 1 0 78 V14 A14 14 0 0 1 14 0 Z" />
      <path fill="white" d="M26 18 H40 L60 52 V18 H74 V76 H60 L40 42 V76 H26 Z" />
    </svg>
  );
  // A decorative initial should not become part of a copied headline.
  if (icon === "local") return <span aria-hidden data-link-icon="local" data-initial={initial} />;
  const brand = BRAND_ICONS[icon];
  if (brand?.kind === "glyph") return (
    <svg {...props} viewBox="0 0 24 24">
      {brand.paths.map((p, i) => <path key={i} d={p.d} fill={p.color} />)}
    </svg>
  );
  return <Globe2 {...props} className="text-text-3" />;
}
