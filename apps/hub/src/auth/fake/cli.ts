import { startFakeOidc } from "./server.js";

/**
 * Starts the fake OpenID provider (M7): `pnpm --filter hub fake-oidc` (in the image: `node dist/fake-oidc.js`).
 * FAKE_OIDC_PORT (default 4020), FAKE_OIDC_HOST (default 127.0.0.1), FAKE_OIDC_ISSUER (default its own address),
 * FAKE_OIDC_PUBLIC_URL (where browsers reach it), FAKE_OIDC_CLIENT_ID / _SECRET (must match the hub's
 * GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET), FAKE_OIDC_EMAIL (who signs in unless /_fake/next says otherwise).
 * Point the hub at it with GOOGLE_OIDC_ISSUER. Never for production: anyone can sign in as anyone.
 */
const email = process.env.FAKE_OIDC_EMAIL;
const fake = await startFakeOidc({
  port: Number(process.env.FAKE_OIDC_PORT ?? 4020),
  host: process.env.FAKE_OIDC_HOST ?? "127.0.0.1",
  issuer: process.env.FAKE_OIDC_ISSUER,
  publicUrl: process.env.FAKE_OIDC_PUBLIC_URL,
  clientId: process.env.FAKE_OIDC_CLIENT_ID ?? "fake-client",
  clientSecret: process.env.FAKE_OIDC_CLIENT_SECRET ?? "fake-secret",
  defaultIdentity: email ? { sub: `fake-${email}`, email, email_verified: true, name: email.split("@")[0] } : undefined,
});
console.log(`Fejk-OIDC lyssnar på ${fake.url} (utfärdare ${fake.issuer})`);
const stop = () => {
  void fake.close().then(() => process.exit(0));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
