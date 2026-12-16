import release from "../release.json";

// An Expo Go update, not a development server. No user state, login ticket,
// forwarded host or query parameter participates in choosing these assets.
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  const platform = request.headers.get("expo-platform");
  const runtime = request.headers.get("expo-runtime-version");
  const headers = {
    "Cache-Control": "private, no-store",
    "Expo-Protocol-Version": "1",
    "Expo-Sfv-Version": "0",
    "Vary": "Expo-Platform, Expo-Runtime-Version",
    "X-Content-Type-Options": "nosniff",
  };
  if (platform && platform.toLowerCase() !== "ios") {
    return new Response("Stringers testversion är för iPhone.", { status: 400, headers });
  }
  if (runtime && !runtime.split(",").some(value => value.trim() === release.runtimeVersion)) {
    return new Response("Uppdatera Expo Go i App Store och försök igen.", { status: 406, headers });
  }
  return new Response(JSON.stringify(release), {
    headers: { ...headers, "Content-Type": "application/expo+json" },
  });
}
