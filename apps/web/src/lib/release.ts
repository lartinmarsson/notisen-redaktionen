export interface Release {
  version: string;
  desktopVersion: string;
  date: string;
  title: string;
  changes: string[];
}

// Release notes are public, plain text only. An older client can still show the
// update control if a newer server changes its metadata format.
export function isRelease(value: unknown): value is Release {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<Release>;
  const version = /^\d+\.\d+\.\d+(?:\+\d+)?$/;
  return typeof r.version === "string" && version.test(r.version)
    && typeof r.desktopVersion === "string" && version.test(r.desktopVersion)
    && typeof r.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && Number.isFinite(Date.parse(r.date))
    && typeof r.title === "string" && !!r.title.trim() && r.title.length <= 160
    && Array.isArray(r.changes) && r.changes.length > 0 && r.changes.length <= 12
    && r.changes.every((note) => typeof note === "string" && !!note.trim() && note.length <= 500);
}
