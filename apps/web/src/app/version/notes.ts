import published from "../../../releases.json";
import { isRelease, type Release } from "@/lib/release";

// The release job can supply an extended list that includes automatically
// described deployments between the hand-written notes. Nothing private enters the client.
const injected = process.env.STRINGER_PUBLIC_RELEASES;
const catalog: unknown = injected ? JSON.parse(injected) : published;
if (!Array.isArray(catalog) || !catalog.length || !catalog.every(isRelease)) {
  throw new Error("Ogiltig versionshistorik för Stringer");
}
export const releases: Release[] = catalog;
