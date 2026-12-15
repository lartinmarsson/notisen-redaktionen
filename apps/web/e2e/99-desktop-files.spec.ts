import { expect, test } from "@playwright/test";
import { desktopFiles, desktopReleaseURL } from "../src/lib/desktop-downloads";

const version = "1.2.3";
const tag = "desktop-v" + version;
const release = { draft: false, prerelease: true, tag_name: tag };
function asset(suffix: string) {
  const name = `Stringer-${version}-${suffix}`;
  return {
    name, size: 102_000_000, state: "uploaded", digest: "sha256:" + "a".repeat(64),
    browser_download_url: `https://github.com/lartinmarsson/notisen-redaktionen/releases/download/${tag}/${name}`,
  };
}

test("desktop downloads are fixed to the configured release and three installer names", () => {
  const win = asset("win-x64.exe");
  const intel = asset("mac-x64.dmg");
  const arm = asset("mac-arm64.dmg");
  const assets = [intel, win, null, asset("win-x64.zip"), arm, asset("win-arm64.exe")];
  const files = desktopFiles(version, { ...release, assets });
  expect(files.map((item) => item.platform)).toEqual(["windows", "mac-arm64", "mac-x64"]);
  expect(files[0]).toEqual({ platform: "windows", size: win.size, sha256: "a".repeat(64), url: win.browser_download_url });
  expect(desktopReleaseURL(version)).toBe("https://api.github.com/repos/lartinmarsson/notisen-redaktionen/releases/tags/desktop-v1.2.3");
  expect(() => desktopReleaseURL("../")).toThrow();
});

test("incomplete releases, unexpected URLs and invalid digests cannot add download links", () => {
  const win = asset("win-x64.exe");
  for (const bad of [null, {}, { ...release, draft: true }, { ...release, prerelease: false }, { ...release, tag_name: "other" }]) {
    expect(desktopFiles(version, bad && { ...bad, assets: [win] })).toEqual([]);
  }
  for (const patch of [{ size: 0 }, { digest: undefined }, { digest: "sha256:abc" },
    { state: "open" }, { browser_download_url: "https://example.org/setup.exe" }]) {
    expect(desktopFiles(version, { ...release, assets: [{ ...win, ...patch }] })).toEqual([]);
  }
  expect(desktopFiles(version, { ...release, assets: [win, win] })).toEqual([]);
});
