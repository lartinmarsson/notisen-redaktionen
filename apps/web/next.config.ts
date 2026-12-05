import type { NextConfig } from "next";

/**
 * The browser only ever talks to this origin (http://localhost:3000) for REST:
 * `/api/*` is proxied to the hub, so the hub's session cookie is a first-party cookie
 * of localhost. The WebSocket goes straight to the hub on the same hostname (see
 * src/lib/realtime.ts); cookies are per host, not per port, so the cookie goes along.
 */
const hubUrl = process.env.HUB_URL ?? "http://127.0.0.1:4000";

const config: NextConfig = {
  transpilePackages: ["@redaktionen/shared"],
  reactStrictMode: true,
  poweredByHeader: false,
  // Separate output dir for the e2e build so it never collides with a running dev server.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  agentRules: false,
  devIndicators: false,
  experimental: {
    agentUpgrade: false,
    // @redaktionen/shared is TypeScript source with NodeNext-style "./x.js" imports.
    // Webpack maps them to the .ts files; Turbopack cannot yet, so dev and build use --webpack.
    extensionAlias: { ".js": [".ts", ".tsx", ".js"] },
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${hubUrl}/:path*` }];
  },
};

export default config;
