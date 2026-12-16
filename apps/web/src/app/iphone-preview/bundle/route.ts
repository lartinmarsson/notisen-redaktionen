import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import release from "../release.json";

// Unpack once at build time. Fail the build rather than serve mismatched assets.
// Next handles HTTP compression. Expo Go expects the plain JS after decoding.
export const dynamic = "force-static";

export async function GET() {
  const bundle = gunzipSync(await readFile(join(process.cwd(), "src/app/iphone-preview/client.js.gz")));
  const icon = await readFile(join(process.cwd(), "public/iphone-preview/icon.png"));
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("base64url");
  if (sha(bundle) !== release.launchAsset.hash || sha(icon) !== release.assets[0]?.hash) {
    throw new Error("Ogiltig iPhone-export. Kör npm run preview:ios i apps/clients/iphone.");
  }
  return new Response(new Uint8Array(bundle), {
    headers: { "Content-Type": release.launchAsset.contentType, "X-Content-Type-Options": "nosniff" },
  });
}
