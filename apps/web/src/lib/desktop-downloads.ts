// The site pins its own desktop version. Never pass through repository-provided URLs.
const repository = "lartinmarsson/notisen-redaktionen";
const targets = [
  ["windows", "win-x64.exe"],
  ["mac-arm64", "mac-arm64.dmg"],
  ["mac-x64", "mac-x64.dmg"],
] as const;

export interface DesktopFile {
  platform: typeof targets[number][0];
  url: string;
  size: number;
  sha256: string;
}

export function desktopReleaseURL(version: string) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Ogiltig datorversion");
  return `https://api.github.com/repos/${repository}/releases/tags/desktop-v${version}`;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function desktopFiles(version: string, release: unknown): DesktopFile[] {
  const tag = "desktop-v" + version;
  if (!/^\d+\.\d+\.\d+$/.test(version) || !record(release) || release.tag_name !== tag ||
    release.draft !== false || release.prerelease !== true || !Array.isArray(release.assets)) return [];
  const files: DesktopFile[] = [];
  for (const [platform, suffix] of targets) {
    const name = `Stringer-${version}-${suffix}`;
    const url = `https://github.com/${repository}/releases/download/${tag}/${name}`;
    const matches = release.assets.filter((asset: unknown) => record(asset) && asset.name === name);
    if (matches.length !== 1) continue;
    const asset: unknown = matches[0];
    if (!record(asset) || asset.state !== "uploaded" || asset.browser_download_url !== url ||
      typeof asset.size !== "number" || !Number.isSafeInteger(asset.size) || asset.size < 10_000_000 ||
      typeof asset.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) continue;
    files.push({ platform, url, size: asset.size, sha256: asset.digest.slice(7) });
  }
  return files;
}
