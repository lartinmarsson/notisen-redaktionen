import desktopPackage from "../../../../../clients/desktop/package.json";
import { desktopFiles, desktopReleaseURL, type DesktopFile } from "@/lib/desktop-downloads";

export const dynamic = "force-dynamic";
const { version } = desktopPackage;

// Collapse concurrent visits into one unauthenticated lookup per web process. Staging
// and local builds have no GitHub credentials. A release must have been published first.
let cached: { files: DesktopFile[]; until: number } | undefined;
let pending: Promise<DesktopFile[]> | undefined;
let retryAt = 0;

async function refresh() {
  const res = await fetch(desktopReleaseURL(version), {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(4500),
    headers: { Accept: "application/vnd.github+json", "User-Agent": "Stringer-Desktop-Downloads" },
  });
  if (!res.ok && res.status !== 404) throw new Error("Kunde inte läsa datorversionen");
  const files = res.ok ? desktopFiles(version, await res.json()) : [];
  cached = { files, until: Date.now() + (files.length === 3 ? 5 * 60_000 : 75_000) };
  return files;
}

export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    if (retryAt > Date.now()) throw new Error("Vänta på nästa försök");
    const files = cached && cached.until > Date.now() ? cached.files :
      await (pending ??= refresh().finally(() => { pending = undefined; }));
    return Response.json({ version, preview: true, files }, { headers });
  } catch {
    if (retryAt <= Date.now()) retryAt = Date.now() + 75_000;
    return Response.json({ version, preview: true, files: [] }, {
      status: 503, headers: { ...headers, "Retry-After": String(Math.ceil((retryAt - Date.now()) / 1000)) },
    });
  }
}
