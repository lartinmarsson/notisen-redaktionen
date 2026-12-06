import type { FakeCatalogTool } from "./fake-mcp.js";

/**
 * M7 step B: 100 fake connector tools in two catalogs — "Ekonomi" with Swedish descriptions (like a
 * Swedish bookkeeping API) and "Workspace" with English ones (like most MCP servers). Names are English
 * snake_case, as servers usually name them. Written out, not tuned to the ranking.
 */
type Action = "list" | "get" | "create" | "update" | "delete" | "send" | "reply" | "share" | "book" | "export";

interface Domain {
  key: string;
  /** Singular and plural in the catalog's language. */
  one: string;
  many: string;
  /** "en"/"ett" for Swedish nouns. */
  article?: string;
  /** Swedish definite form ("fakturan"). */
  definite?: string;
  params: string[];
  actions: Action[];
}

const SV: Record<Action, (d: Domain) => string> = {
  list: (d) => `Listar ${d.many} med filter på datum och status.`,
  get: (d) => `Hämtar ${d.article} ${d.one} med alla detaljer.`,
  create: (d) => `Skapar ${d.article} ny ${d.one}.`,
  update: (d) => `Uppdaterar ${d.article} befintlig ${d.one}.`,
  delete: (d) => `Raderar ${d.article} ${d.one}.`,
  send: (d) => `Skickar ${d.definite} till kunden via e-post.`,
  reply: () => "",
  share: () => "",
  book: (d) => `Bokför ${d.definite} så att den blir slutgiltig.`,
  export: (d) => `Exporterar ${d.many} till en fil (CSV eller PDF).`,
};

const EN: Record<Action, (d: Domain) => string> = {
  list: (d) => `Lists ${d.many} with optional filters.`,
  get: (d) => `Gets a single ${d.one} by id.`,
  create: (d) => `Creates a new ${d.one}.`,
  update: (d) => `Updates an existing ${d.one}.`,
  delete: (d) => `Deletes a ${d.one} permanently.`,
  send: () => "Sends an email message to one or more recipients.",
  reply: () => "Replies to an email message in the same thread.",
  share: (d) => `Shares a ${d.one} with other people by email address.`,
  book: () => "",
  export: (d) => `Exports ${d.many} to CSV.`,
};

const EKONOMI: Domain[] = [
  {
    key: "invoice",
    one: "faktura",
    many: "fakturor",
    article: "en",
    definite: "fakturan",
    params: ["customer_number", "due_date", "rows"],
    actions: ["list", "get", "create", "send", "book"],
  },
  {
    key: "customer",
    one: "kund",
    many: "kunder",
    article: "en",
    params: ["name", "org_number", "email"],
    actions: ["list", "get", "create", "update", "delete"],
  },
  {
    key: "supplier",
    one: "leverantör",
    many: "leverantörer",
    article: "en",
    params: ["name", "org_number", "bankgiro"],
    actions: ["list", "get", "create", "update", "delete"],
  },
  {
    key: "article",
    one: "artikel",
    many: "artiklar",
    article: "en",
    params: ["article_number", "description", "price"],
    actions: ["list", "get", "create", "update", "delete"],
  },
  {
    key: "voucher",
    one: "verifikation",
    many: "verifikationer",
    article: "en",
    definite: "verifikationen",
    params: ["series", "transaction_date", "rows"],
    actions: ["list", "get", "create", "export", "book"],
  },
  {
    key: "expense",
    one: "utlägg",
    many: "utlägg",
    article: "ett",
    params: ["amount", "receipt", "employee"],
    actions: ["list", "get", "create", "update", "delete"],
  },
  {
    key: "payment",
    one: "betalning",
    many: "betalningar",
    article: "en",
    params: ["invoice_number", "amount", "date"],
    actions: ["list", "get", "create", "update", "export"],
  },
  {
    key: "order",
    one: "order",
    many: "ordrar",
    article: "en",
    params: ["customer_number", "rows", "delivery_date"],
    actions: ["list", "get", "create", "update", "delete"],
  },
  {
    key: "project",
    one: "projekt",
    many: "projekt",
    article: "ett",
    params: ["project_number", "description", "start_date"],
    actions: ["list", "get", "create", "update", "delete"],
  },
  {
    key: "account",
    one: "konto",
    many: "konton i kontoplanen",
    article: "ett",
    params: ["number", "description", "year"],
    actions: ["list", "get", "create", "update", "export"],
  },
];

const WORKSPACE: Domain[] = [
  {
    key: "calendar",
    one: "calendar event",
    many: "calendar events",
    params: ["title", "start", "end", "attendees"],
    actions: ["list", "get", "create", "update", "delete"],
  },
  {
    key: "mail",
    one: "email message",
    many: "email messages in the inbox",
    params: ["to", "subject", "body", "thread_id"],
    actions: ["list", "get", "send", "reply", "delete"],
  },
  {
    key: "drive",
    one: "file",
    many: "files and folders",
    params: ["path", "folder_id", "content"],
    actions: ["list", "get", "create", "share", "delete"],
  },
  {
    key: "docs",
    one: "document",
    many: "documents",
    params: ["document_id", "title", "text"],
    actions: ["list", "get", "create", "update", "share"],
  },
  {
    key: "tasks",
    one: "task",
    many: "tasks in a task list",
    params: ["task_list", "title", "due"],
    actions: ["list", "get", "create", "update", "delete"],
  },
  {
    key: "chat",
    one: "channel message",
    many: "channels",
    params: ["channel", "text", "thread_ts"],
    actions: ["list", "get", "create", "update", "delete"],
  },
  { key: "contacts", one: "contact", many: "contacts", params: ["name", "email", "phone"], actions: ["list", "get", "create", "update", "delete"] },
  {
    key: "sheets",
    one: "spreadsheet",
    many: "spreadsheets",
    params: ["spreadsheet_id", "range", "values"],
    actions: ["list", "get", "create", "update", "export"],
  },
  { key: "notes", one: "note", many: "notes", params: ["note_id", "title", "text"], actions: ["list", "get", "create", "update", "delete"] },
  {
    key: "tickets",
    one: "support ticket",
    many: "support tickets",
    params: ["ticket_id", "subject", "priority"],
    actions: ["list", "get", "create", "update", "delete"],
  },
];

function build(domains: Domain[], text: Record<Action, (d: Domain) => string>): FakeCatalogTool[] {
  return domains.flatMap((d) =>
    d.actions.map((a) => ({
      name: `${d.key}_${a}`,
      description: text[a](d),
      params: d.params,
      readOnly: a === "list" || a === "get" || a === "export",
    })),
  );
}

export const EKONOMI_TOOLS: FakeCatalogTool[] = build(EKONOMI, SV);
export const WORKSPACE_TOOLS: FakeCatalogTool[] = build(WORKSPACE, EN);
