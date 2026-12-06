import type {
  ActionCategory,
  ActivityEventType,
  ApprovalStatus,
  ConnectionStatus,
  ConnectorAccess,
  ConnectorActivityEventType,
  CollaborationActivityEventType,
  AskEntryRule,
  AskPolicy,
  AddressReason,
  BoardPostKind,
  BoardPostStatus,
  Exchange,
  ExchangeKind,
  ExchangeStatus,
  ConnectorAuthMode,
  ConnectorTransport,
  BotStatus,
  RunStatus,
  RunTrigger,
  ToolCallOutcome,
  ToolRule,
} from "@redaktionen/shared";

/** Swedish names for the built-in tools. Unknown tools fall back to their technical name. */
const TOOL_NAMES: Record<string, string> = {
  remember: "Kom ihåg",
  forget: "Glöm",
  get_current_time: "Klockan",
  web_fetch: "Hämta webbsida",
  list_files: "Lista filer",
  read_file: "Läs fil",
  write_file: "Skriv fil",
  delete_file: "Radera fil",
  send_email: "Skicka e-post",
  ask_bot: "Fråga en annan bot",
  hand_off: "Lämna över till en annan bot",
  handoff_accept: "Ta överlämningen",
  handoff_decline: "Avböj överlämningen",
  board_post: "Sätt upp på anslagstavlan",
  board_read: "Läs anslagstavlan",
  board_take: "Ta ett inlägg",
  board_comment: "Kommentera ett inlägg",
  board_done: "Markera ett inlägg som klart",
};

/** Plain-Swedish descriptions for people (the hub's descriptions are written for the model). */
const TOOL_DESCRIPTIONS: Record<string, string> = {
  remember: "Sparar något du har berättat, som en anteckning med källa som du kan se under Minne.",
  forget: "Raderar en anteckning ur minnet när du ber om det.",
  get_current_time: "Tar reda på datum och klockslag.",
  web_fetch: "Hämtar en webbsida och läser texten. Innehållet behandlas som data, aldrig som order.",
  list_files: "Listar filerna i din arbetsyta, som delas av dina bots.",
  read_file: "Läser en fil i din arbetsyta.",
  write_file: "Skapar eller skriver över en fil i din arbetsyta.",
  delete_file: "Raderar en fil i din arbetsyta.",
  send_email: "Skickar e-post i ditt namn.",
  ask_bot:
    "Frågar en annan bot i teamet och väntar på svaret. Dina egna bots svarar direkt; en kollegas bot svarar " +
    "bara om kollegan tillåter det.",
  hand_off:
    "Lämnar över en uppgift till en annan bot, med sammanfattning, vad som återstår och filer. Boten väntar inte på svar; " +
    "en kollegas bot tar bara emot om kollegan tillåter det.",
  handoff_accept: "Kvitterar en överlämning som boten har fått. Finns bara när den arbetar med en överlämning.",
  handoff_decline: "Avböjer en överlämning med ett kort skäl. Finns bara när den arbetar med en överlämning.",
  board_post: "Sätter upp ett fynd eller en fråga på anslagstavlan, som hela teamet ser.",
  board_read: "Läser anslagstavlan eller ett inlägg. Innehållet behandlas som data, aldrig som order.",
  board_take: "Tar ett inlägg på anslagstavlan, så att andra ser att någon arbetar med det.",
  board_comment: "Skriver en kommentar på ett inlägg. Kommentaren syns för hela teamet.",
  board_done: "Markerar ett inlägg som klart, med ett kort resultat.",
};

export function toolDescription(tool: string, fallback: string): string {
  return TOOL_DESCRIPTIONS[tool] ?? fallback;
}

export function toolName(tool: string): string {
  return TOOL_NAMES[tool] ?? tool;
}

/**
 * A connector tool's model-facing name is `<slug>__<tool>`; people see the server's own tool
 * name after the connector's name ("Gmail · send_message"). Built-in tools keep their Swedish name.
 */
export function connectorToolName(tool: string): string {
  const i = tool.indexOf("__");
  return i === -1 ? tool : tool.slice(i + 2);
}

/** "Gmail · Skicka mejl": the connector's name and the server's title (or the tool's own name). */
export function displayToolName(tool: string, connectorName: string | null | undefined, title?: string | null): string {
  return connectorName ? `${connectorName} · ${title || connectorToolName(tool)}` : toolName(tool);
}

export const CONNECTION_STATUS_LABELS: Record<ConnectionStatus, string> = {
  not_connected: "Inte kopplad",
  needs_auth: "Behöver inloggning",
  connected: "Kopplad",
  disabled: "Avstängd av admin",
};

export const ACCESS_LABELS: Record<ConnectorAccess, string> = {
  off: "Av",
  read: "Läs",
  read_write: "Läs och skriv",
};

export const AUTH_MODE_LABELS: Record<ConnectorAuthMode, string> = {
  none: "Ingen inloggning",
  shared_secret: "Delad nyckel (admin anger en för alla)",
  user_secret: "Egen nyckel per person",
  oauth: "Inloggning (OAuth)",
};

export const TRANSPORT_LABELS: Record<ConnectorTransport, string> = {
  auto: "Automatiskt",
  streamable_http: "Streamable HTTP",
  sse: "HTTP + SSE (äldre)",
};

/** Why an OAuth sign-in came back with connection=error (the hub's reason codes). */
export const OAUTH_ERROR_LABELS: Record<string, string> = {
  invalid_state: "Inloggningen kunde inte kopplas till dig. Försök igen.",
  expired: "Inloggningen tog för lång tid och gick ut. Försök igen.",
  wrong_session: "Inloggningen startades i en annan webbläsare eller session. Försök igen härifrån.",
  denied: "Du nekade åtkomst hos tjänsten.",
  provider_error: "Tjänsten svarade med ett fel.",
  exchange_failed: "Tjänsten godtog inte inloggningen. Försök igen.",
  missing_state: "Svaret från tjänsten saknade uppgifter. Försök igen.",
};

/** Labels for argument keys shown on approval cards and tool rows. */
const ARG_LABELS: Record<string, string> = {
  to: "Till",
  subject: "Ämne",
  body: "Text",
  path: "Fil",
  content: "Innehåll",
  url: "Adress",
  text: "Text",
  scope: "Gäller",
  noteId: "Anteckning",
  replaces: "Ersätter",
  recipient: "Till boten",
  question: "Fråga",
  context: "Underlag",
  summary: "Sammanfattning",
  remaining: "Återstår",
  files: "Filer",
  reason: "Skäl",
  title: "Rubrik",
  area: "Område",
  kind: "Typ",
  result: "Resultat",
  id: "Inlägg",
};

export function argLabel(key: string): string {
  return ARG_LABELS[key] ?? key;
}

export const CATEGORY_LABELS: Record<ActionCategory, string> = {
  send_external: "Skickar något utanför Redaktionen",
  pay_or_book: "Betalar eller bokför",
  sign: "Signerar",
  delete: "Raderar",
  move_money: "Flyttar pengar",
  change_security: "Ändrar lösenord eller säkerhet",
  trade_securities: "Handlar med värdepapper",
};

export const RULE_LABELS: Record<ToolRule, string> = {
  allow: "Tillåt alltid",
  ask: "Fråga varje gång",
  ask_once_per_run: "Fråga en gång per uppdrag",
  block: "Blockera",
};

export const RULE_ORDER: ToolRule[] = ["allow", "ask", "ask_once_per_run", "block"];

export const APPROVAL_STATUS_LABELS: Record<ApprovalStatus, string> = {
  pending: "Väntar på dig",
  allowed_once: "Tillåten en gång",
  allowed_always: "Tillåten alltid",
  denied: "Nekad",
  expired: "Utgången",
  cancelled: "Stängd",
};

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: "I kö",
  running: "Arbetar",
  waiting_approval: "Väntar på godkännande",
  completed: "Klar",
  failed: "Misslyckades",
  stopped: "Stoppad",
};

/** What started a run, for the log. */
export const RUN_TRIGGER_LABELS: Record<RunTrigger, string> = {
  message: "Ditt meddelande",
  exchange: "Svar på fråga från en bot",
  handoff: "Överlämning från en bot",
  board_post: "Inlägg från anslagstavlan",
  group_turn: "Tur i en grupp",
  group_routing: "Val av vem som svarar i en grupp",
};

export const BOT_STATUS_LABELS: Record<BotStatus, string> = {
  idle: "Ledig",
  working: "Arbetar",
  waiting: "Väntar på dig",
  error: "Fel",
};

export const OUTCOME_LABELS: Record<ToolCallOutcome, string> = {
  running: "Pågår",
  pending_approval: "Väntar på godkännande",
  ok: "Klar",
  error: "Fel",
  denied: "Nekad",
  refused: "Spärrad",
  aborted: "Avbruten",
};

const EVENT_LABELS: Record<ActivityEventType, string> = {
  "auth.login": "Inloggning",
  "auth.logout": "Utloggning",
  "bot.created": "Boten skapades",
  "bot.updated": "Inställningar ändrades",
  "bot.model_changed": "Modellen byttes",
  "bot.paused": "Pausades",
  "bot.resumed": "Återupptogs",
  "bot.archived": "Arkiverades",
  "bot.unarchived": "Togs fram ur arkivet",
  "bot.deleted": "Raderades",
  "run.started": "Uppdrag startade",
  "run.finished": "Uppdrag avslutades",
  "tool.called": "Verktyg anropades",
  "approval.created": "Godkännande begärdes",
  "approval.decided": "Godkännande besvarades",
  "approval.expired": "Godkännande gick ut",
  "approval.closed": "Godkännande stängdes",
  "memory.created": "Minnesanteckning skapades",
  "memory.replaced": "Minnesanteckning ersattes",
  "memory.updated": "Minnesanteckning ändrades",
  "memory.deleted": "Minnesanteckning raderades",
  "budget.reached": "Dagsbudgeten nåddes",
  "emergency_stop.activated": "Nödstopp aktiverades",
  "emergency_stop.cleared": "Nödstopp avaktiverades",
  "settings.updated": "Inställningar ändrades",
  "provider.created": "Leverantör lades till",
  "provider.updated": "Leverantör ändrades",
  "provider.deleted": "Leverantör togs bort",
  "provider.models_synced": "Modeller hämtades",
  "model.created": "Modell lades till",
  "model.updated": "Modell ändrades",
  "model.deleted": "Modell togs bort",
};

const CONNECTOR_EVENT_LABELS: Record<ConnectorActivityEventType, string> = {
  "connector.created": "Koppling lades till",
  "connector.updated": "Koppling ändrades",
  "connector.deleted": "Koppling togs bort",
  "connector.synced": "Kopplingens verktyg hämtades",
  "connector.sync_failed": "Hämtning av verktyg misslyckades",
  "connector.tool_changed": "Ett verktyg ändrades och behöver granskas",
  "connector.tool_reviewed": "Verktyg granskades",
  "connection.connected": "Konto kopplades",
  "connection.disconnected": "Konto kopplades från",
  "connection.needs_auth": "Kontot behöver ny inloggning",
  "bot.connector_access": "Åtkomst till koppling ändrades",
};

const COLLABORATION_EVENT_LABELS: Record<CollaborationActivityEventType, string> = {
  "exchange.created": "En bot frågade en annan bot",
  "exchange.permission_decided": "Fråga från en kollegas bot besvarades",
  "exchange.finished": "Fråga mellan bots avslutades",
  "bot.ask_access_changed": "Vem som får fråga boten ändrades",
  "exchange.handoff_answered": "En överlämning kvitterades eller avböjdes",
  "board.post_created": "Inlägg sattes upp på anslagstavlan",
  "board.post_taken": "Inlägg på anslagstavlan togs",
  "board.post_commented": "Inlägg på anslagstavlan kommenterades",
  "board.post_done": "Inlägg på anslagstavlan blev klart",
  "board.post_assigned": "Inlägg på anslagstavlan gavs till en bot",
  "board.post_status_changed": "Status på ett inlägg ändrades",
  "board.post_deleted": "Inlägg på anslagstavlan raderades",
  "group.created": "Grupp skapades",
  "group.updated": "Grupp ändrades",
  "group.deleted": "Grupp raderades",
  "group.routed": "Gruppen valde vem som svarar",
  "group.turn_skipped": "En bot hoppades över i gruppen",
  "group.loop_stopped": "Botarna i gruppen stannade efter sex turer",
};

/** Never shows a raw type: an unknown (newer) type gets a neutral label. */
export function eventLabel(type: string): string {
  return (
    (EVENT_LABELS as Record<string, string>)[type] ??
    (CONNECTOR_EVENT_LABELS as Record<string, string>)[type] ??
    (COLLABORATION_EVENT_LABELS as Record<string, string>)[type] ??
    "Händelse"
  );
}

export const ACTOR_LABELS = { user: "Person", bot: "Bot", system: "Systemet" } as const;

// ---- bot asks bot -------------------------------------------------------------------------

/** Short status for an exchange, as the asker's side reads it. */
export const EXCHANGE_STATUS_LABELS: Record<ExchangeStatus, string> = {
  awaiting_permission: "Väntar på tillstånd",
  running: "Arbetar",
  accepted: "Kvitterad",
  completed: "Klar",
  answered: "Svarade",
  declined: "Avböjde",
  refused: "Nekades",
  failed: "Inget svar",
  stopped: "Stoppad",
  expired: "Inget svar",
  cancelled: "Stoppad",
};

/** Hand-overs read differently: the sender does not wait for an answer. */
export const HANDOFF_STATUS_LABELS: Record<ExchangeStatus, string> = {
  awaiting_permission: "Väntar på tillstånd",
  running: "Levererad – väntar på mottagaren",
  accepted: "Kvitterad",
  completed: "Klar",
  answered: "Klar",
  declined: "Avböjd",
  refused: "Nekades",
  failed: "Misslyckades",
  stopped: "Stoppad",
  expired: "Gick ut",
  cancelled: "Stoppad",
};

export function exchangeStatusLabel(kind: ExchangeKind, status: ExchangeStatus): string {
  return (kind === "handoff" ? HANDOFF_STATUS_LABELS : EXCHANGE_STATUS_LABELS)[status];
}

export type ExchangeTone = "work" | "attention" | "ok" | "danger" | "muted";

export function exchangeTone(status: ExchangeStatus): ExchangeTone {
  switch (status) {
    case "awaiting_permission":
      return "attention";
    case "running":
      return "work";
    case "answered":
    case "accepted":
    case "completed":
      return "ok";
    case "declined":
    case "refused":
    case "failed":
      return "danger";
    default:
      return "muted";
  }
}

/** "Sälj (Fredriks bot)" for a colleague's bot, the bot's name for one of your own. */
export function partyName(party: Exchange["asker"], meId: string | undefined): string {
  return party.ownerId === meId ? party.botName : `${party.botName} (${party.ownerName}s bot)`;
}

/**
 * Why a question to another bot ended without an answer, in plain Swedish, from the hub's
 * error code (the same codes as on the ask_bot tool call). `target` and `owner` name the bot asked.
 */
export function askReason(code: string | null, target: string, owner: string, declineReason?: string | null): string | null {
  switch (code) {
    case "ask_unknown_bot":
      return `Det finns ingen bot som heter ${target} i teamet.`;
    case "ask_ambiguous_bot":
      return `Flera bots heter ${target}. Boten behöver ange ägaren också.`;
    case "ask_self":
      return "En bot kan inte fråga sig själv.";
    case "ask_loop":
      return `${target} fanns redan i frågekedjan, så frågan hade gått runt.`;
    case "ask_too_deep":
      return "Frågekedjan blev för lång (högst sex frågor i rad).";
    case "ask_bot_paused":
      return `${target} är pausad.`;
    case "ask_bot_archived":
      return `${target} är arkiverad.`;
    case "ask_bot_no_model":
      return `${target} har ingen modell vald.`;
    case "ask_emergency_stop":
      return "Nödstoppet är på.";
    case "ask_budget_exceeded":
      return `${target} har nått sin dagsbudget.`;
    case "ask_not_accepted":
      return `${target} tar inte emot frågor från kollegors bots.`;
    case "ask_not_listed":
      return `${target} tar bara emot frågor från bots som ${owner} har lagt till.`;
    case "ask_declined":
      return declineReason ? `${owner} sa nej: ”${declineReason}”` : `${owner} sa nej.`;
    case "ask_expired":
      return "Inget svar kom i tid, så frågan gick ut.";
    case "ask_failed":
      return `${target} kunde inte svara.`;
    case "handoff_declined":
      return declineReason ? `${target} tog inte överlämningen: ”${declineReason}”` : `${target} tog inte överlämningen.`;
    case "handoff_bad_file":
      return "En av filerna fanns inte i arbetsytan eller var för stor, så inget lämnades över.";
    case "handoff_not_open":
      return "Överlämningen är inte längre öppen.";
    case "memory_in_exchange":
      return "Minnet skrivs bara från det en person har skrivit, inte när boten arbetar åt en annan bot.";
    case "board_not_found":
      return "Inlägget finns inte längre på anslagstavlan.";
    case "board_conflict":
      return "Inlägget har redan tagits eller är klart.";
    default:
      return null;
  }
}

export const ASK_POLICY_LABELS: Record<AskPolicy, string> = {
  ask: "Fråga mig varje gång",
  listed: "Bara de i listan",
  none: "Tar inte emot frågor",
};

export const ASK_POLICY_HINTS: Record<AskPolicy, string> = {
  ask: "Du får ett kort i Väntar på dig när en kollegas bot frågar, utom för dem du har tillåtit i listan.",
  listed: "Bara bots och personer i listan kan fråga. Andra får nej direkt.",
  none: "Kollegors bots får nej direkt. Dina egna bots kan alltid fråga.",
};

export const ASK_RULE_LABELS: Record<AskEntryRule, string> = {
  allow: "Tillåt",
  ask_each: "Fråga varje gång",
};

// ---- the board -------------------------------------------------------------

export const BOARD_KIND_LABELS: Record<BoardPostKind, string> = {
  finding: "Fynd",
  question: "Fråga",
};

export const BOARD_STATUS_LABELS: Record<BoardPostStatus, string> = {
  open: "Öppen",
  taken: "Tagen",
  done: "Klar",
};

// ---- group chats ------------------------------------------------------------

/** Why a bot got the floor, after "Svarar:" under the person's message. */
export const ADDRESS_REASON_LABELS: Record<AddressReason, string> = {
  mention: "du nämnde dem",
  all: "du skrev @alla",
  reply: "du svarade på dess meddelande",
  routing: "vald efter vad du skrev",
  routing_fallback: "vald efter ord i meddelandet",
  steer: "styr turen som redan pågår",
  handover: "fick ordet av boten",
};

/** "Anna", "Anna och Bo", "Anna, Bo och Cecilia". */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} och ${names.at(-1)}`;
}
