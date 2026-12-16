import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import jsQR from "jsqr";
import { IPHONE_PREVIEW_URL } from "../../../web/src/lib/iphone-preview.ts";
import { ORIGIN } from "../navigation.ts";

const web = file => readFileSync(new URL("../../../web/" + file, import.meta.url));
const sha = data => createHash("sha256").update(data).digest("base64url");

test("the QR decodes offline to the exact public preview URL with no login parameters", () => {
  const svg = web("public/iphone-preview/qr.svg").toString();
  const side = Number(svg.match(/viewBox="0 0 (\d+) /)[1]) * 4;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const [, x, y, width] of svg.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
    for (let row = y * 4; row < y * 4 + 4; row++) {
      for (let col = x * 4; col < x * 4 + width * 4; col++) {
        const offset = (row * side + col) * 4;
        pixels.fill(0, offset, offset + 3);
      }
    }
  }
  assert.equal(jsQR(pixels, side, side)?.data, IPHONE_PREVIEW_URL);
  assert.equal(IPHONE_PREVIEW_URL, "exps://stringer.notisenmedia.se/iphone-preview/manifest");
});

test("Expo preview contains the correct plain JS and icon for this project", () => {
  const update = JSON.parse(web("src/app/iphone-preview/release.json"));
  const app = JSON.parse(readFileSync("app.json")).expo;
  const sdk = JSON.parse(readFileSync("node_modules/expo/package.json")).version.split(".")[0] + ".0.0";
  const js = gunzipSync(web("src/app/iphone-preview/client.js.gz"));
  const icon = web("public/iphone-preview/icon.png");
  assert.match(update.id, /^[\da-f-]{36}$/);
  assert.ok(Number.isFinite(Date.parse(update.createdAt)));
  assert.equal(update.runtimeVersion, "exposdk:" + sdk);
  assert.ok(update.extra.scopeKey.startsWith("@anonymous/" + app.slug + "-"));
  assert.equal(update.extra.expoClient.sdkVersion, sdk);
  assert.equal(update.extra.expoClient.version, app.version);
  assert.equal(update.extra.expoGo, undefined);
  assert.equal(update.launchAsset.contentType, "application/javascript");
  assert.equal(update.launchAsset.hash, sha(js));
  assert.equal(update.launchAsset.url, ORIGIN + "/iphone-preview/bundle?v=" + sha(js));
  assert.ok(js.includes("__DEV__=false") && js.includes(ORIGIN));
  assert.equal(update.assets.length, 1);
  assert.equal(update.assets[0].hash, sha(icon));
  assert.equal(update.assets[0].url, ORIGIN + "/iphone-preview/icon.png?v=" + update.assets[0].key);
  assert.equal(update.assets[0].url, update.extra.expoClient.iconUrl);
  assert.ok(icon.equals(readFileSync(app.icon)) && js.includes(update.assets[0].key));
});
