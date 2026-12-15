import { releases } from "./notes";

// Keep the build ID backwards compatible with clients opened before release notes.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ buildId: process.env.STRINGER_BUILD_ID, release: releases[0] }, {
    headers: { "Cache-Control": "no-store" },
  });
}
