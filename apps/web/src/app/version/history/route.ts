import { releases } from "../notes";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ releases }, { headers: { "Cache-Control": "no-store" } });
}
