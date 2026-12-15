import type { NextConfig } from "next";

/**
 * The browser only ever talks to this origin (http://localhost:3000): `/api/*` is proxied
 * to the hub, so the hub's session cookie is a first-party cookie of this origin. That
 * includes the WebSocket: src/lib/realtime.ts connects to `/api/ws` here, and the same
 * rewrite forwards the upgrade to the hub's `/ws` (in both `next dev` and `next start`).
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
  // The server route and the JS already loaded in an open tab must refer to the
  // same build, even when next start runs on a different host than next build.
  webpack(config, { buildId, webpack, isServer }) {
    config.plugins.push(new webpack.DefinePlugin({
      "process.env.STRINGER_BUILD_ID": JSON.stringify(buildId),
      ...(isServer ? { "process.env.STRINGER_PUBLIC_RELEASES": JSON.stringify(process.env.STRINGER_PUBLIC_RELEASES ?? "") } : {}),
    }));
    return config;
  },
  experimental: {
    agentUpgrade: false,
    // @redaktionen/shared is TypeScript source with NodeNext-style "./x.js" imports.
    // Webpack maps them to the .ts files; Turbopack cannot yet, so dev and build use --webpack.
    extensionAlias: { ".js": [".ts", ".tsx", ".js"] },
    // Uploads go through the /api rewrite. Next cuts proxied bodies at 10 MB by default; the hub
    // has its own limit (WORKSPACE_UPLOAD_MAX_BYTES), so the proxy must not cut below it.
    proxyClientMaxBodySize: "64mb",
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${hubUrl}/:path*` }];
  },
};

export default config;
