import { z } from "zod";
import { IdSchema } from "./common.js";

// Only this catalog determines where a reused OAuth client can be used and what
// permissions the Workspace picker can request. No endpoint or scope from the UI.
const google = "https://www.googleapis.com/auth/";
export const GOOGLE_WORKSPACE_SERVICES = [
  {
    key: "gmail", name: "Gmail", initial: "G", color: "#BE123C",
    description: "Läsa, söka och skriva utkast i din Gmail. Att skicka frågar alltid först.",
    url: "https://gmailmcp.googleapis.com/mcp/v1self",
    scope: `${google}gmail.readonly ${google}gmail.compose`,
  },
  {
    key: "google-calendar", name: "Google Kalender", initial: "K", color: "#2F55D4",
    description: "Se och boka händelser i dina kalendrar.",
    url: "https://calendarmcp.googleapis.com/mcp/v1self",
    scope: `${google}calendar.events ${google}calendar.calendarlist.readonly`,
  },
  {
    key: "google-drive", name: "Google Drive", initial: "D", color: "#4D7C0F",
    description: "Söka och läsa filer i din Drive.",
    url: "https://drivemcp.googleapis.com/mcp/v1self",
    scope: `${google}drive.readonly`,
  },
  {
    key: "google-docs", name: "Google Dokument", initial: "Dk", color: "#2F55D4",
    description: "Läsa och skriva i dina dokument.",
    url: "https://docsmcp.googleapis.com/mcp/v1self",
    scope: `${google}documents ${google}drive.readonly`,
  },
  {
    key: "google-sheets", name: "Google Kalkylark", initial: "Ka", color: "#0F766E",
    description: "Läsa och fylla i dina kalkylark.",
    url: "https://sheetsmcp.googleapis.com/mcp/v1self",
    scope: `${google}spreadsheets ${google}drive.readonly`,
  },
  {
    key: "google-slides", name: "Google Presentationer", initial: "P", color: "#D49011",
    description: "Läsa och redigera dina presentationer.",
    url: "https://slidesmcp.googleapis.com/mcp/v1self",
    scope: `${google}presentations ${google}drive.readonly`,
  },
] as const;

export type GoogleWorkspaceService = (typeof GOOGLE_WORKSPACE_SERVICES)[number];
const GoogleWorkspaceKeySchema = z.enum(GOOGLE_WORKSPACE_SERVICES.map((s) => s.key));
export type GoogleWorkspaceKey = z.infer<typeof GoogleWorkspaceKeySchema>;

export const GoogleWorkspaceConnectSchema = z.object({
  services: z.array(GoogleWorkspaceKeySchema).min(1).max(GOOGLE_WORKSPACE_SERVICES.length)
    .refine((keys) => new Set(keys).size === keys.length, "Välj varje Google-tjänst högst en gång."),
  sourceId: IdSchema.optional(),
  client: z.object({
    clientId: z.string().trim().min(1).max(500),
    clientSecret: z.string().trim().min(1).max(2000),
  }).strict().optional(),
}).strict().refine((v) => !!v.client !== !!v.sourceId, "Välj en befintlig Google-klient eller ange en ny.");
export type GoogleWorkspaceConnect = z.infer<typeof GoogleWorkspaceConnectSchema>;
export interface GoogleWorkspaceStatus {
  redirectUri: string;
  sources: { id: string; name: string }[];
  services: {
    key: GoogleWorkspaceKey;
    status: "available" | "not_connected" | "connected" | "disabled" | "needs_auth" | "custom";
    connectorId: string | null;
    sourceId: string | null;
  }[];
}
