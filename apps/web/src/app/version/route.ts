// A public build identifier only. Never cache it or couple it to the user's session.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ buildId: process.env.STRINGER_BUILD_ID }, {
    headers: { "Cache-Control": "no-store" },
  });
}
