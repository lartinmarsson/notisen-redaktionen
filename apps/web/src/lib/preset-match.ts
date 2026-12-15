import { CONNECTOR_PRESETS, type ConnectorPreset } from "./connector-presets";

/** The host name of an address, lower case; null when it is not an address. */
export function hostOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url.trim()).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * The ready-made app a server is, by its host name (gmailmcp.googleapis.com → Gmail,
 * fortnox.furulabs.se → Fortnox). Every preset has a host of its own, so the host is enough.
 */
export function presetForHost(host: string | null | undefined, presets: ConnectorPreset[] = CONNECTOR_PRESETS): ConnectorPreset | undefined {
  const h = host?.trim().toLowerCase();
  if (!h) return undefined;
  return presets.find((p) => hostOf(p.url) === h);
}

/**
 * The ready-made apps no admin has added yet: none of the connectors (on or off) is on the
 * preset's server. In list order.
 */
export function presetsNotAdded(hosts: (string | null | undefined)[], presets: ConnectorPreset[] = CONNECTOR_PRESETS): ConnectorPreset[] {
  const taken = new Set(hosts.map((h) => h?.trim().toLowerCase()).filter((h): h is string => !!h));
  return presets.filter((p) => {
    const h = hostOf(p.url);
    return !h || !taken.has(h);
  });
}

/** Logos can match a hostname. Authentication defaults require the exact trusted endpoint. */
export function presetForAddress(raw: string): ConnectorPreset | undefined {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return undefined;
    return CONNECTOR_PRESETS.find((p) => new URL(p.url).href === url.href);
  } catch { return undefined; }
}
