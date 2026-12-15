import type { ConnectorAuthMode, ConnectorTransport } from "@redaktionen/shared";

/**
 * Ready-made connectors for Inställningar → Kopplingar: one click fills the form, the admin
 * checks it and saves. Addresses checked 2026-12-07 (each answers with MCP or OAuth metadata).
 */
export interface ConnectorPreset {
  key: string;
  group: "Google" | "Notisen" | "Furulabs" | "Övriga";
  name: string;
  description: string;
  initial: string;
  color: string;
  url: string;
  transport?: ConnectorTransport;
  mode: Extract<ConnectorAuthMode, "oauth" | "user_secret">;
  /** user_secret: what each person is asked for. */
  secretLabel?: string;
  /** oauth: the scopes to ask for. */
  scope?: string;
  /** oauth without dynamic registration: the admin must enter a client id and secret. */
  needsClient?: boolean;
  /** Shown above the form: what the admin has to do or know. */
  hint: string;
}

const G = "https://www.googleapis.com/auth/";
const GOOGLE_HINT =
  "Google registrerar inte klienter själv. I Google Cloud: slå på både tjänstens API och dess MCP-API, lägg in behörigheterna nedan under Data Access, och skapa en klient av typen Webbapplikation med omdirigeringsadressen nedan och rutan »Use this client for an AI-powered agent« ikryssad. Fyll sedan i klient-id och klienthemlighet. Samma klient fungerar för alla Google-kopplingar.";

export const CONNECTOR_PRESETS: ConnectorPreset[] = [
  {
    key: "gmail",
    group: "Google",
    name: "Gmail",
    description: "Läsa, söka och skriva utkast i din Gmail. Att skicka frågar alltid först.",
    initial: "G",
    color: "#BE123C",
    url: "https://gmailmcp.googleapis.com/mcp/v1self",
    mode: "oauth",
    scope: `${G}gmail.readonly ${G}gmail.compose`,
    needsClient: true,
    hint: GOOGLE_HINT,
  },
  {
    key: "google-calendar",
    group: "Google",
    name: "Google Kalender",
    description: "Se och boka händelser i dina kalendrar.",
    initial: "K",
    color: "#2F55D4",
    url: "https://calendarmcp.googleapis.com/mcp/v1self",
    mode: "oauth",
    scope: `${G}calendar.events ${G}calendar.calendarlist.readonly`,
    needsClient: true,
    hint: GOOGLE_HINT,
  },
  {
    key: "google-drive",
    group: "Google",
    name: "Google Drive",
    description: "Söka och läsa filer i din Drive.",
    initial: "D",
    color: "#4D7C0F",
    url: "https://drivemcp.googleapis.com/mcp/v1self",
    mode: "oauth",
    scope: `${G}drive.readonly`,
    needsClient: true,
    hint: GOOGLE_HINT,
  },
  {
    key: "google-docs",
    group: "Google",
    name: "Google Dokument",
    description: "Läsa och skriva i dina dokument.",
    initial: "Dk",
    color: "#2F55D4",
    url: "https://docsmcp.googleapis.com/mcp/v1self",
    mode: "oauth",
    scope: `${G}documents ${G}drive.readonly`,
    needsClient: true,
    hint: GOOGLE_HINT,
  },
  {
    key: "google-sheets",
    group: "Google",
    name: "Google Kalkylark",
    description: "Läsa och fylla i dina kalkylark.",
    initial: "Ka",
    color: "#0F766E",
    url: "https://sheetsmcp.googleapis.com/mcp/v1self",
    mode: "oauth",
    scope: `${G}spreadsheets ${G}drive.readonly`,
    needsClient: true,
    hint: GOOGLE_HINT,
  },
  {
    key: "pulse",
    group: "Notisen",
    name: "Pulse",
    description: "Trafik, annonser och sökord från Pulse.",
    initial: "P",
    color: "#C2410C",
    url: "https://adsdata.notisen.se/api/mcp",
    mode: "user_secret",
    secretLabel: "Pulse-nyckel (börjar med pulse_)",
    hint: "Var och en anger sin egen nyckel från Pulse när de kopplar.",
  },
  {
    key: "hub",
    group: "Notisen",
    name: "HUB",
    description: "Artiklar, nyhetstips och partnerwidgetar i Notisen HUB.",
    initial: "H",
    color: "#475569",
    url: "https://hub.notisen.se/api/mcp",
    mode: "user_secret",
    secretLabel: "HUB-nyckel",
    hint: "Varje person ansluter med sin egen API-nyckel från Notisen HUB. ”HUB-nyckel” är rubriken på det privata nyckelfältet.",
  },
  {
    key: "relay",
    group: "Notisen",
    name: "Notisen Relay",
    description: "Inlägg, kommentarer och statistik för redaktionens sociala kanaler.",
    initial: "R",
    color: "#BE123C",
    url: "https://relay.notisen.se/mcp",
    transport: "streamable_http",
    mode: "user_secret",
    secretLabel: "Relay-nyckel",
    hint: "Skapa en nyckel per bot i Relay under Inställningar → API-nycklar. Välj read om boten bara ska läsa. Ange nyckeln i nästa steg.",
  },
  {
    key: "krim",
    group: "Notisen",
    name: "Krim",
    description: "Krimdatabasen: händelser, domar och ärenden.",
    initial: "Kr",
    color: "#BE123C",
    url: "https://krim.srv1589190.hstgr.cloud/api/mcp",
    mode: "user_secret",
    secretLabel: "Krim-nyckel (börjar med krim_)",
    hint: "Var och en anger sin egen nyckel från Krim när de kopplar.",
  },
  {
    key: "atlas",
    group: "Notisen",
    name: "Atlas",
    description: "Kunskapsbasen: företag, kontakter och bolagsbevakning.",
    initial: "A",
    color: "#7C3AED",
    url: "https://atlas.srv1589190.hstgr.cloud/api/mcp",
    mode: "user_secret",
    secretLabel: "Atlas-nyckel",
    hint: "Var och en anger sin egen nyckel från Atlas när de kopplar.",
  },
  {
    key: "crm",
    group: "Notisen",
    name: "Notisen CRM",
    description: "Bolag, arbetslistan, affärer, fakturor och utskick. Kan logga kontakter och lägga upp affärer.",
    initial: "C",
    color: "#0F766E",
    url: "https://crm.notisenmedia.se/api/mcp",
    mode: "user_secret",
    secretLabel: "CRM-nyckel (börjar med crm_)",
    hint: "Var och en anger sin egen nyckel från CRM:et när de kopplar.",
  },
  {
    key: "leif",
    group: "Notisen",
    name: "Leif",
    description: "AI-redaktionens bevakningar, uppdrag och tips.",
    initial: "L",
    color: "#B45309",
    url: "https://leif.srv1589190.hstgr.cloud/mcp",
    mode: "user_secret",
    secretLabel: "Leif-nyckel",
    hint: "Var och en anger sin egen nyckel från Leif när de kopplar.",
  },
  {
    key: "fortnox",
    group: "Furulabs",
    name: "Fortnox",
    description: "Bokföringen i Fortnox via Furulabs MCP.",
    initial: "F",
    color: "#0F766E",
    url: "https://fortnox.furulabs.se/mcp",
    mode: "oauth",
    hint: "Var och en loggar in hos Furulabs och väljer sina bolag. Hubben registrerar sig själv.",
  },
  {
    key: "telavox",
    group: "Furulabs",
    name: "Telavox",
    description: "Samtal, köer och inspelningar i Telavox.",
    initial: "T",
    color: "#7C3AED",
    url: "https://telavox.srv2001365.hstgr.cloud/mcp",
    mode: "oauth",
    hint: "Var och en loggar in med sitt Telavox-konto. Hubben registrerar sig själv.",
  },
  {
    key: "slack",
    group: "Övriga",
    name: "Slack",
    description: "Läsa, söka och skriva i Slack som du själv. Att skicka frågar först.",
    initial: "S",
    color: "#7C3AED",
    url: "https://mcp.slack.com/mcp",
    mode: "oauth",
    // Slack's own separator is a comma. Search, read channels/threads/DMs, people, send.
    scope: [
      "search:read.public",
      "search:read.private",
      "search:read.mpim",
      "search:read.im",
      "search:read.users",
      "channels:history",
      "groups:history",
      "mpim:history",
      "im:history",
      "channels:read",
      "groups:read",
      "mpim:read",
      "im:read",
      "users:read",
      "users:read.email",
      "chat:write",
    ].join(","),
    needsClient: true,
    hint: "Slack registrerar inte klienter själv. På api.slack.com/apps: skapa en intern app i er arbetsyta (inte publik distribution), slå på »Slack Model Context Protocol (MCP) Server« under Agents, lägg in omdirigeringsadressen nedan under OAuth & Permissions → Redirect URLs och behörigheterna nedan under User Token Scopes. Fyll sedan i Client ID och Client Secret från Basic Information.",
  },
  {
    key: "linear",
    group: "Övriga",
    name: "Linear",
    description: "Ärenden och projekt i Linear.",
    initial: "Li",
    color: "#475569",
    url: "https://mcp.linear.app/mcp",
    mode: "oauth",
    hint: "Var och en loggar in med sitt Linear-konto. Hubben registrerar sig själv.",
  },
  {
    key: "notion",
    group: "Övriga",
    name: "Notion",
    description: "Sidor och databaser i Notion.",
    initial: "N",
    color: "#475569",
    url: "https://mcp.notion.com/mcp",
    mode: "oauth",
    hint: "Var och en loggar in med sitt Notion-konto. Hubben registrerar sig själv.",
  },
];

export const PRESET_GROUPS: ConnectorPreset["group"][] = ["Google", "Notisen", "Furulabs", "Övriga"];

/** Same server, whatever trailing slash or case the stored address has. */
export function sameConnectorUrl(a: string | null | undefined, b: string): boolean {
  if (!a) return false;
  const norm = (u: string) => u.trim().toLowerCase().replace(/\/+$/, "");
  return norm(a) === norm(b);
}
