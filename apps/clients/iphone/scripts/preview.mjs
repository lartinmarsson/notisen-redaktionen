// Publish only an iOS production export, never a Metro development server.
// Run from apps/clients/iphone with npm run preview:ios.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { basename, join } from "node:path";
import { gzipSync } from "node:zlib";
import { toQR } from "toqr";
import { IPHONE_PREVIEW_URL } from "../../../web/src/lib/iphone-preview.ts";
import { ORIGIN } from "../navigation.ts";

function qrSvg(value) {
  const bits = toQR(value, 3); // Q error correction
  const side = Math.sqrt(bits.length);
  const size = side + 8; // four white modules per side
  let path = "";
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      if (!bits[y * side + x]) continue;
      const start = x;
      while (x + 1 < side && bits[y * side + x + 1]) x++;
      const length = x - start + 1;
      path += `M${start + 4} ${y + 4}h${length}v1h-${length}z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="${path}" fill="black"/></svg>\n`;
}

const json = path => JSON.parse(readFileSync(path, "utf8"));
const sha = data => createHash("sha256").update(data).digest("base64url");
const { name, slug, version } = json("app.json").expo;
const sdkVersion = json("node_modules/expo/package.json").version.split(".")[0] + ".0.0";
const ios = json("dist/go/metadata.json").fileMetadata.ios;
if (!ios.bundle.endsWith(".js") || ios.assets.length !== 1 || ios.assets[0].ext !== "png") {
  throw Error("Expected plain JavaScript and one icon. Review the export before adding new assets.");
}
const bundle = readFileSync(join("dist/go", ios.bundle));
const source = new TextDecoder("utf-8", { fatal: true }).decode(bundle);
if (!source.includes("__DEV__=false") || !source.includes(ORIGIN) ||
    /sourceMappingURL=|[A-Za-z]:[\\/]+(?:Projects|Users)[\\/]|\/Users\/|\/home\/|__DEV__=true/.test(source)) {
  throw Error("Refusing to publish a development bundle or local paths.");
}
const asset = ios.assets[0].path.replaceAll("\\", "/");
const key = basename(asset);
const icon = readFileSync(join("dist/go", asset));
if (!/^[\da-f]{32}$/.test(key) || !source.includes(key) || !icon.equals(readFileSync("assets/icon.png"))) {
  throw Error("Unexpected app icon in the bundle.");
}

const base = ORIGIN + "/iphone-preview";
if (IPHONE_PREVIEW_URL.replace(/^exps:/, "https:") !== base + "/manifest") throw Error("Wrong QR destination");
const hash = sha(bundle);
const iconUrl = base + "/icon.png?v=" + key;
const release = {
  runtimeVersion: "exposdk:" + sdkVersion,
  launchAsset: { key: "bundle-" + hash, hash, contentType: "application/javascript", url: base + "/bundle?v=" + hash },
  assets: [{ key, hash: sha(icon), fileExtension: ".png", contentType: "image/png", url: iconUrl }],
  metadata: {},
  extra: {
    scopeKey: "@anonymous/stringer-iphone-abb72dfa-3c7c-45cd-af8e-5d4db491a0f6",
    expoClient: { name, slug, version, sdkVersion, platforms: ["ios"], iconUrl },
  },
};
const files = "../../web/public/iphone-preview";
const server = "../../web/src/app/iphone-preview";
mkdirSync(files, { recursive: true });
mkdirSync(server, { recursive: true });
const out = join(server, "release.json");
const { id, createdAt, ...previous } = existsSync(out) ? json(out) : {};
// Preserve the update identity on a reproducible rebuild.
const identity = JSON.stringify(previous) === JSON.stringify(release)
  ? { id, createdAt }
  : { id: randomUUID(), createdAt: new Date().toISOString() };
writeFileSync(join(server, "client.js.gz"), gzipSync(bundle, { level: 9 }));
writeFileSync(join(files, "icon.png"), icon);
writeFileSync(join(files, "qr.svg"), qrSvg(IPHONE_PREVIEW_URL));
writeFileSync(out, JSON.stringify({ ...identity, ...release }, null, 2) + "\n");
console.log("Stringer för Expo Go", sdkVersion, identity.id, bundle.length, "bytes");
