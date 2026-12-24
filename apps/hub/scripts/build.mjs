// M7: the production build of the hub (docker/hub.Dockerfile). The hub runs with tsx in development;
// in the image it runs as plain JavaScript from dist/, without tsx or any other dev dependency.
// Everything from node_modules stays external (installed with `pnpm deploy --prod`); the workspace
// package @redaktionen/shared (TypeScript source) is bundled in.
import { copyFileSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const external = Object.keys(pkg.dependencies).filter((d) => !d.startsWith("@redaktionen/"));

rmSync(path.join(root, "dist"), { recursive: true, force: true });
await build({
  absWorkingDir: root,
  entryPoints: {
    server: "src/server.ts",
    migrate: "src/db/migrate-cli.ts",
    seed: "src/db/seed-cli.ts",
    user: "src/cli/user.ts",
    "rotate-secrets": "src/cli/rotate-secrets.ts",
    "fake-oidc": "src/auth/fake/cli.ts",
  },
  outdir: "dist",
  bundle: true,
  splitting: true,
  format: "esm",
  platform: "node",
  target: "node22",
  sourcemap: true,
  // Subpath imports (drizzle-orm/pg-core, @modelcontextprotocol/sdk/client/…) are external too.
  external: [...external, ...external.map((d) => `${d}/*`)],
  logLevel: "info",
});
copyFileSync(path.join(root, "src/lib/stall-probe.mjs"), path.join(root, "dist/stall-probe.mjs"));
