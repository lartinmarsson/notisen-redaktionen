import type {
  BotAutonomy,
  TaskPriority,
  TaskStuckReason,
  ConnectorTriggerPausedReason,
  ConnectorTriggerPollOutcome,
  AccountActivityEventType,
  TeamActivityEventType,
  ImprovementStatus,
  ImprovementActivityEventType,
  SlackActivityEventType,
  SlackRequestStatus,
  ActionCategory,
  ActivityEventType,
  ApprovalStatus,
  ConnectionStatus,
  ConnectorAccess,
  ConnectorWriteRule,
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
  AutomationRunStatus,
  AutomationSkipReason,
  BriefKind,
  BrowserLoginStatus,
  BrowserProfileStatus,
  VaultUsage,
  HandoffDelivery,
  ModelTier,
  NotificationKind,
  ProactiveSkipReason,
  ProactivityActivityEventType,
  RoutineDelivery,
  RoutineRunTrigger,
  RunStatus,
  RunTrigger,
  SelfCheckMode,
  SelfCheckStatus,
  SuggestionStatus,
  TierReason,
  ToolCallErrorCode,
  ToolCallOutcome,
  ToolLimitOp,
  ToolRule,
} from "@redaktionen/shared";

/** Swedish names for the built-in tools. Unknown tools fall back to their technical name. */
const TOOL_NAMES: Record<string, string> = {
  remember: "Kom ihåg",
  forget: "Glöm",
  get_current_time: "Klockan",
  list_models: "Visa tillgängliga modeller",
  configure_models: "Ändra botens modellval",
  search_tools: "Sök bland verktygen",
  web_fetch: "Hämta webbsida",
  web_search: "Sök på webben",
  search_conversations: "Sök i tidigare samtal",
  delegate_research: "Sök i delar",
  list_files: "Lista filer",
  read_file: "Läs fil",
  gmail_get_attachments: "Hämta bilagor",
  write_file: "Skriv fil",
  delete_file: "Radera fil",
  table_append: "Spara rader i arbetsfil",
  table_read: "Läs arbetsfil",
  create_image: "Skapa bild",
  fetch_image: "Hämta bild",
  edit_image: "Redigera bild",
  create_map: "Skapa karta",
  send_email: "Skicka e-post",
  slack_read: "Läs Slack",
  slack_post: "Posta i Slack",
  ask_bot: "Fråga en annan bot",
  ask_owner: "Fråga dig",
  hand_off: "Lämna över till en annan bot",
  handoff_accept: "Ta överlämningen",
  handoff_decline: "Avböj överlämningen",
  board_post: "Sätt upp på anslagstavlan",
  board_read: "Läs anslagstavlan",
  board_take: "Ta ett inlägg",
  board_comment: "Kommentera ett inlägg",
  board_done: "Markera ett inlägg som klart",
  task_create: "Skapa ett ärende",
  task_submit: "Lämna in ett ärende",
  task_verify: "Kontrollera ett ärende",
  propose_routine: "Skapa en rutin",
  schedule_followup: "Boka en uppföljning",
  cancel_followup: "Ta bort en uppföljning",
  create_suggestion: "Lämna ett förslag",
  team_overview: "Överblick över dina bots",
  create_bot: "Skapa bot",
  update_bot: "Ändra en bots inställningar",
  add_app: "Lägg upp en app",
  browser_open: "Öppna webbsida",
  browser_read: "Läs sidan",
  browser_click: "Klicka på sidan",
  browser_type: "Skriv på sidan",
  browser_key: "Tryck en tangent",
  browser_back: "Gå tillbaka",
  browser_screenshot: "Skärmbild av sidan",
  browser_request_login: "Be dig logga in",
  browser_fill_login: "Fyll i inloggning från valvet",
};

/** The browser's tools (milestone 5): shown under Webbläsare, not with the other built-in tools. */
export function isBrowserTool(tool: string): boolean {
  return tool.startsWith("browser_");
}

/** Plain-Swedish descriptions for people (the hub's descriptions are written for the model). */
const TOOL_DESCRIPTIONS: Record<string, string> = {
  remember: "Sparar något du har berättat. Under Kunskap ser du minnet och dess källa.",
  forget: "Arkiverar ett minne när du ber om det. Du kan återställa det under Kunskap.",
  list_models: "Visar tillgängliga modeller och botens modellval i din privata chatt.",
  configure_models: "Föreslår nya modellval i din privata chatt. Ändringar kräver ditt godkännande och hoppas över i Kör fritt.",
  get_current_time: "Tar reda på datum och klockslag.",
  web_fetch: "Hämtar en webbsida och läser texten. Innehållet behandlas som data, aldrig som order.",
  web_search: "Söker på webben, i nyheter eller efter lokala företag på en ort. Träffarna behandlas som data, aldrig som order.",
  search_conversations: "Söker i botens tidigare samtal med dig, bara era privata trådar.",
  delegate_research:
    "Delar ett stort research- eller insamlingsuppdrag i 2–5 delar som söks samtidigt. Varje del får bara läsa och spara filer, " +
    "och boten får tillbaka en sammanfattning med källor per del. Delarnas sökningar syns i uppdragets logg.",
  list_files: "Listar filerna i din arbetsyta, som delas av dina bots.",
  read_file: "Läser en fil i din arbetsyta.",
  write_file: "Skapar eller skriver över en fil i din arbetsyta.",
  delete_file: "Raderar en fil i din arbetsyta.",
  table_append:
    "Sparar det boten samlar in (till exempel bolag) som rader i en CSV-fil i din arbetsyta, med källa per rad och utan dubbletter. Filen öppnas i Excel.",
  table_read: "Läser en arbetsfil (CSV) i din arbetsyta som tabell. Innehållet behandlas som data, aldrig som order.",
  fetch_image: "Hämtar en bild från en webbadress och sparar den i din arbetsyta under bilder. Innehållet behandlas som data, aldrig som order.",
  create_map:
    "Ritar en karta över en plats eller adress med en nål på platsen och sparar den som bild i din arbetsyta under bilder. Kartan kommer från OpenStreetMap och källan står i bilden.",
  edit_image:
    "Redigerar en bild i din arbetsyta utan AI: roterar, beskär, förminskar eller breddar den till ett format med suddiga kanter. Originalet ligger kvar, resultatet sparas som en ny bild under bilder.",
  create_image: "Skapar en bild ur en beskrivning med den bildmodell som en admin har valt. Bilden sparas i din arbetsyta under bilder och visas i tråden.",
  send_email: "Skickar e-post i ditt namn.",
  slack_read:
    "Läser Slack med botens egen Slack-app: kanalerna den är med i, senaste inläggen i en kanal och trådar. Bara när du själv frågar boten, " +
    "aldrig åt en kollega. Innehållet behandlas som data, aldrig som order.",
  slack_post: "Postar som boten i en Slack-kanal den är med i. Med Tillåt alltid eller Kör fritt kan inlägget gå ut direkt.",
  ask_bot:
    "Frågar en annan bot i teamet och väntar på svaret. Dina egna bots svarar direkt; en kollegas bot svarar " +
    "bara om kollegan tillåter det.",
  ask_owner:
    "Ställer en kort fråga till dig med 2–4 svar som knappar och väntar på svaret. Ett svar kan göra något direkt, " +
    "till exempel dölja en kommentar; kortet visar då vad. Du kan också svara med ett meddelande.",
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
  task_create:
    "Skapar ett ärende på anslagstavlan med ansvarig bot, Klart när och kontrollant. En annan ansvarig bot får ärendet i sin tråd; en kollegas bot bara om kollegan tillåter det.",
  task_submit: "Lämnar in ett ärende boten är ansvarig för, med bevis. Ärendet blir klart först när någon annan har kontrollerat det.",
  task_verify: "Godkänner eller underkänner ett ärende boten är kontrollant för, efter att själv ha kontrollerat det.",
  propose_routine:
    "I Kör fritt kan du beställa en rutin direkt i din privata chatt. Ange uppgiften och när den ska köras. Annars får du granska ett förslag.",
  schedule_followup:
    "Boten bokar en uppföljning åt sig själv, till exempel om 14 dagar. Då får den ett meddelande i sin egen tråd. Inget kort, utom när uppdraget har läst innehåll utifrån. Högst 20 åt gången.",
  cancel_followup: "Visar botens bokade uppföljningar, eller tar bort en av dem.",
  create_suggestion: "Lämnar ett förslag till dig under en genomsökning. Finns bara när boten söker igenom sitt område.",
  team_overview:
    "Ger huvudboten en överblick över dina bots: modell, webbläsare, status, senaste uppdrag, väntande godkännanden, rutiner och förslag. Bara din huvudbot har den.",
  add_app:
    "En admins huvudbot lägger upp en ny app (MCP-server) när du ger den namn och adress. Du får alltid ett kort först. Nyckeln klistrar du in själv under Appar, aldrig i chatten.",
  create_bot: "Huvudboten föreslår en ny bot när du ber om det. Du får alltid ett kort och boten skapas först när du säger ja.",
  update_bot:
    "Huvudboten föreslår en ändring av en av dina bots, eller av sig själv: namn, etikett, område, instruktion, modell, webbläsare och appar. Du får alltid ett kort och inget ändras förrän du säger ja.",
  browser_open: "Öppnar en webbsida i din webbläsare. Sidans innehåll behandlas som data, aldrig som order.",
  browser_read: "Läser sidan som är öppen: rubrik, adress och vad som går att klicka på eller skriva i.",
  browser_click: "Klickar på något på sidan. Frågar dig först, om inte sajten är tillåten.",
  browser_type: "Skriver text i ett fält på sidan. Frågar dig först, om inte sajten är tillåten. Aldrig lösenord.",
  browser_key: "Trycker en tangent, till exempel Enter. Frågar dig först, om inte sajten är tillåten.",
  browser_back: "Går tillbaka till föregående sida.",
  browser_screenshot: "Tar en skärmbild av sidan. Inmatningsfält är maskerade.",
  browser_request_login: "Ber dig logga in åt boten i webbläsarens live-vy. Boten väntar tills du är klar.",
  browser_fill_login: "Fyller i användarnamn och lösenord från valvet. Boten ser aldrig lösenordet.",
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

/**
 * What a bot may do in an app, as one choice: the access and, with read_write, whether its writes ask
 * first (BotConnector.writeRule). "read_write" is "fråga först"; "read_write_allow" is writeRule "allow".
 */
export type AppAccessChoice = ConnectorAccess | "read_write_allow";
export const APP_ACCESS_CHOICES: readonly AppAccessChoice[] = ["off", "read", "read_write", "read_write_allow"];
export const APP_ACCESS_LABELS: Record<AppAccessChoice, string> = {
  off: "Av",
  read: "Bara läsa",
  read_write: "Läsa och skriva – fråga först",
  read_write_allow: "Läsa och skriva utan att fråga",
};
export const APP_ACCESS_HELP: Record<AppAccessChoice, string> = {
  off: "Boten kan inte använda något härifrån.",
  read: "Boten läser utan att fråga men kan inte ändra något.",
  read_write: "Boten kan läsa direkt. Den frågar normalt innan den ändrar eller skickar något.",
  read_write_allow:
    "Boten kan ändra och skicka direkt med granskade verktyg. Skyddade åtgärder kan kräva godkännande. I Kör fritt hoppar boten över dem utan att fråga.",
};

export function appAccessChoice(access: ConnectorAccess, writeRule: ConnectorWriteRule | undefined): AppAccessChoice {
  return access === "read_write" && writeRule === "allow" ? "read_write_allow" : access;
}

export function appAccessRequest(choice: AppAccessChoice): { access: ConnectorAccess; writeRule: ConnectorWriteRule } {
  return choice === "read_write_allow" ? { access: "read_write", writeRule: "allow" } : { access: choice, writeRule: "ask" };
}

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
  client_rejected: "Tjänsten godtog inte appens inställningar (klient-id, hemlighet, omdirigeringsadress eller behörigheter). Be en admin kontrollera kopplingen.",
  missing_state: "Svaret från tjänsten saknade uppgifter. Försök igen.",
};

/** Labels for argument keys shown on approval cards and tool rows. */
const ARG_LABELS: Record<string, string> = {
  to: "Till",
  subject: "Ämne",
  body: "Text",
  path: "Fil",
  prompt: "Beskrivning",
  format: "Format",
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
  delivery: "Leverans",
  why: "Varför",
  sources: "Källor",
  action: "Föreslagen åtgärd",
  urgent: "Brådskande",
  urgentReason: "Varför brådskande",
  importance: "Vikt",
  boardPostId: "Inlägg",
  ref: "Element",
  key: "Tangent",
  submit: "Tryck Enter efteråt",
  login: "Inloggning",
  bot: "Bot",
  name: "Namn",
  label: "Etikett",
  instructions: "Instruktion",
  model: "Modell",
  browser: "Webbläsare",
  apps: "Appar",
};

export function argLabel(key: string): string {
  return ARG_LABELS[key] ?? key;
}

export const CATEGORY_LABELS: Record<ActionCategory, string> = {
  send_external: "Skickar något utanför Stringer",
  pay_or_book: "Betalar eller bokför",
  sign: "Signerar",
  delete: "Raderar",
  move_money: "Flyttar pengar",
  change_security: "Ändrar lösenord eller säkerhet",
  trade_securities: "Handlar med värdepapper",
};

/** Självständighet: how often a bot asks its owner (Bot.autonomy), in order from most to fewest cards. */
export const AUTONOMY_LEVELS: readonly BotAutonomy[] = ["ask", "independent", "free"];
export const AUTONOMY_LABELS: Record<BotAutonomy, string> = {
  ask: "Frågar ofta",
  independent: "Självständig",
  free: "Kör fritt",
};
export const AUTONOMY_HELP: Record<BotAutonomy, (name: string) => string> = {
  ask: (name) => `${name} frågar normalt innan den skickar något, klickar på en webbsida eller öppnar en adress den själv har satt ihop.`,
  independent: (name) =>
    `${name} surfar, hämtar och arbetar utan att fråga. Den frågar normalt innan den skickar mejl eller publicerar inlägg.`,
  free: (name) =>
    `Inga godkännandekort. I dina uppdrag gör ${name} tillåtna ändringar direkt med granskade appverktyg och skickar också mejl utan att fråga.`,
};
/** What the owner gives up at the level; nothing to say for "ask". */
export const AUTONOMY_RISK: Record<BotAutonomy, string | null> = {
  ask: null,
  independent: "En webbsida eller ett mejl kan då lura boten att föra ut uppgifter ur samtalet i en webbadress.",
  free: "Ett mejl kan gå till fel mottagare eller en artikel publiceras innan du hinner granska den.",
};
/** Shown at an app set to "fråga först" for a bot on Kör fritt: the level decides there. */
export const APP_ACCESS_FREE_NOTE =
  "Kör fritt gäller även när appen står på ”fråga först”. I dina uppdrag kan boten ändra och skicka direkt med granskade verktyg. Det som kräver godkännande hoppas över.";
export function autonomyLimits(level: BotAutonomy): string {
  return level === "free"
    ? "Boten hoppar över skyddade och spärrade åtgärder, verktyg du satt på ”Fråga” och allt den saknar åtkomst till. Vid externt startade uppdrag blockeras utskick och ändringar som annars kräver ditt godkännande."
    : "Du kan ge enskilda verktyg egna regler. Skyddade åtgärder som radering och signering kräver fortfarande godkännande.";
}

export const RULE_LABELS: Record<ToolRule, string> = {
  allow: "Tillåt alltid",
  allow_within: "Tillåt inom gränser",
  ask: "Fråga varje gång",
  ask_once_per_run: "Fråga en gång per uppdrag",
  block: "Blockera",
};

export const RULE_ORDER: ToolRule[] = ["allow", "allow_within", "ask", "ask_once_per_run", "block"];

/** The conditions of "Tillåt inom gränser", in the order the owner picks them. */
export const LIMIT_OP_LABELS: Record<ToolLimitOp, string> = {
  max: "högst",
  min: "minst",
  one_of: "är en av",
  not_contains: "innehåller inte",
  ends_with: "slutar på",
};
export const LIMIT_OP_ORDER: ToolLimitOp[] = ["max", "min", "one_of", "not_contains", "ends_with"];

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
  routine: "Rutin",
  webhook: "Webhook",
  scan: "Genomsökning",
  suggestion: "Godtaget förslag",
  brief: "Morgonbrief",
  board_trigger: "Tavelbevakning",
  connector_trigger: "Mejl- eller filbevakning",
  reflection: "Veckoreflektion",
  slack: "Slack",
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
  "memory.imported": "Minne importerades från en annan AI-assistent",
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
  "connector.tool_changed": "Ett verktyg ändrades och behöver godkännas",
  "connector.tool_reviewed": "Verktyg godkändes",
  "connector.tools_reviewed": "Appens märkning godtogs",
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
  "board.task_submitted": "Ärende lämnades in för kontroll",
  "board.task_verified": "Ärende kontrollerades",
  "group.created": "Grupp skapades",
  "group.updated": "Grupp ändrades",
  "group.deleted": "Grupp raderades",
  "group.routed": "Gruppen valde vem som svarar",
  "group.turn_skipped": "En bot hoppades över i gruppen",
  "group.loop_stopped": "Botarna i gruppen stannade efter sex turer",
};

const PROACTIVITY_EVENT_LABELS: Record<ProactivityActivityEventType, string> = {
  "run.fallback": "Reservmodellen tog över",
  "run.checked": "Svaret självgranskades",
  "routine.created": "Rutin skapades",
  "routine.updated": "Rutin ändrades",
  "routine.deleted": "Rutin raderades",
  "routine.paused": "Rutin pausades",
  "routine.resumed": "Rutin återupptogs",
  "routine.run_skipped": "En rutinkörning hoppades över",
  "followup.created": "Uppföljning bokades",
  "followup.deleted": "Uppföljning togs bort",
  "webhook.created": "Webhook skapades",
  "webhook.updated": "Webhook ändrades",
  "webhook.deleted": "Webhook raderades",
  "webhook.secret_rotated": "Webhookens hemlighet byttes",
  "webhook.paused": "Webhook pausades",
  "webhook.resumed": "Webhook återupptogs",
  "webhook.received": "Webhook tog emot ett event",
  "scan.settings_updated": "Inställningar för genomsökning ändrades",
  "scan.skipped": "En genomsökning hoppades över",
  "scan.budget_reached": "Den proaktiva budgeten nåddes",
  "suggestion.created": "Förslag skapades",
  "suggestion.accepted": "Förslag godtogs",
  "suggestion.dismissed": "Förslag avfärdades",
  "suggestion.snoozed": "Förslag sköts upp",
  "suggestion.routine": "Förslag gjordes till rutin",
  "suggestion_rule.created": "Regel för förslag lades till",
  "suggestion_rule.updated": "Regel för förslag ändrades",
  "suggestion_rule.deleted": "Regel för förslag togs bort",
  "notification.settings_updated": "Inställningar för notiser ändrades",
  "brief.created": "Morgonbrief skapades",
  "board_trigger.created": "Tavelbevakning skapades",
  "board_trigger.updated": "Tavelbevakning ändrades",
  "board_trigger.deleted": "Tavelbevakning raderades",
  "board_trigger.paused": "Tavelbevakning pausades",
  "board_trigger.resumed": "Tavelbevakning återupptogs",
  "board_trigger.matched": "Ett inlägg matchade en tavelbevakning",
  "connector_trigger.created": "Mejl- eller filbevakning skapades",
  "connector_trigger.updated": "Mejl- eller filbevakning ändrades",
  "connector_trigger.deleted": "Mejl- eller filbevakning raderades",
  "connector_trigger.paused": "Mejl- eller filbevakning pausades",
  "connector_trigger.resumed": "Mejl- eller filbevakning återupptogs",
  "connector_trigger.polled": "Mejl- eller filbevakning kontrollerade kopplingen",
  "connector_trigger.fired": "Nya mejl eller filer startade ett uppdrag",
  "trigger_source.updated": "Källa för triggers sparades",
  "trigger_source.deleted": "Källa för triggers togs bort",
  "browser.site_rule_created": "Sajt tilläts för boten",
  "browser.site_rule_deleted": "Tillåten sajt togs bort",
  "browser.domain_blocked": "Domän spärrades för alla bots",
  "browser.domain_unblocked": "Spärrad domän togs bort",
  "browser.login_requested": "Boten bad dig logga in",
  "browser.login_done": "Du loggade in åt boten",
  "browser.login_cancelled": "Inloggningen avbröts",
  "browser.login_expired": "Inloggningen gick ut",
  "browser.takeover_started": "Du tog över webbläsaren",
  "browser.takeover_ended": "Du lämnade tillbaka webbläsaren",
  "browser.strong_login_marked": "Inloggad med BankID eller liknande: varje handling på sajten frågar",
  "browser.site_logged_out": "Du loggade ut från en sajt i webbläsaren",
  "browser.profile_reset": "Webbläsaren återställdes",
  "vault.login_created": "Inloggning lades till i valvet",
  "vault.login_updated": "Inloggning i valvet ändrades",
  "vault.login_deleted": "Inloggning togs bort ur valvet",
  "vault.access_changed": "Vilka bots som får använda en inloggning ändrades",
  "vault.login_used": "En bot använde en inloggning från valvet",
  "skill.created": "Färdighet skapades",
  "skill.updated": "Färdighet ändrades",
  "skill.restored": "En äldre version av en färdighet återställdes",
  "skill.deleted": "Färdighet raderades",
  "skill.used": "Ett uppdrag använde en färdighet",
  "tool.within_limits": "Verktyg kördes utan att fråga, inom gränserna",
};

const IMPROVEMENT_EVENT_LABELS: Record<ImprovementActivityEventType, string> = {
  "run.reviewed": "Svaret fick en oberoende granskning",
  "reflection.settings_updated": "Veckoreflektionen ändrades",
  "reflection.started": "Veckoreflektionen började",
  "reflection.finished": "Veckoreflektionen blev klar",
  "reflection.empty": "Veckoreflektionen hade inget att gå igenom",
  "reflection.skipped": "Veckoreflektionen hoppades över",
  "improvement.proposed": "Ett förslag lämnades",
  "improvement.accepted": "Ett förslag godtogs",
  "improvement.dismissed": "Ett förslag avfärdades",
  "improvement.snoozed": "Ett förslag sköts upp",
  "improvement.undone": "Ett godtaget förslag ångrades",
  "instructions.updated": "Instruktionerna ändrades",
  "instructions.restored": "En äldre version av instruktionerna återställdes",
  "tool_wish.recorded": "Ett önskat verktyg skickades till en admin",
  "tool_wish.closed": "Ett önskat verktyg markerades som klart",
  "review.settings_updated": "Granskningens modell ändrades",
};

/** Slack is built in the next round; its events still get words in the log. */
const SLACK_EVENT_LABELS: Record<SlackActivityEventType, string> = {
  "slack.connected": "Slack kopplades",
  "slack.disconnected": "Slack kopplades från",
  "slack.connection_failed": "Kopplingen till Slack misslyckades",
  "slack.removed": "Slack togs bort",
  "slack.identity_updated": "Botens namn eller bild i Slack ändrades",
  "slack.message_received": "Ett meddelande kom från Slack",
  "slack.message_posted": "Boten skrev i Slack",
  "slack.stranger": "En okänd person skrev i Slack",
  "slack.loop_stopped": "Botarna i Slack stannade",
  "slack.request_created": "En förfrågan kom från Slack",
  "slack.request_decided": "En förfrågan från Slack besvarades",
  "slack.button_pressed": "En knapp trycktes i Slack",
  "slack.delivery_failed": "Leveransen till Slack misslyckades",
  "slack.workspace_saved": "Slack-arbetsytan kopplades",
  "slack.workspace_removed": "Slack-arbetsytan togs bort",
  "slack.app_created": "En Slack-app skapades för boten",
  "slack.app_installed": "Botens Slack-app installerades",
  "slack.external_bot_seen": "En extern bot försökte prata med boten i Slack",
  "slack.external_bot_allowed": "En extern bot fick prata med boten i Slack",
  "slack.external_bot_removed": "En extern bot får inte längre prata med boten i Slack",
};

/** A colleague's Slack request once it is no longer waiting (cancelled: the owner was deactivated, M7). */
export function slackRequestStatusLabel(request: { status: SlackRequestStatus }): string {
  switch (request.status) {
    case "pending":
      return "Väntar på svar";
    case "allowed":
      return "Boten fick svara";
    case "denied":
      return "Nekad";
    case "expired":
      return "Gick ut utan svar";
    case "cancelled":
      return "Avbruten – ägaren är avstängd";
  }
}

/** Milestone 7: sign-in and the people who may sign in. */
export const ACCOUNT_EVENT_LABELS: Record<AccountActivityEventType, string> = {
  "auth.login_refused": "Inloggning nekades",
  "user.created": "Person lades till",
  "user.updated": "Person ändrades",
  "user.deactivated": "Person stängdes av",
  "user.reactivated": "Person återaktiverades",
};

/** Milestone 8 step A: moving bots between people, and substitutes for approval cards. */
export const TEAM_EVENT_LABELS: Record<TeamActivityEventType, string> = {
  "bot.transferred": "Boten flyttades till en annan person",
  "substitute.set": "Ersättare valdes",
  "substitute.removed": "Ersättare togs bort",
  "substitute.ended": "Ersättare upphörde",
  "bot.duplicated": "Boten kopierades till en ny bot",
  "budget.notified": "Notis om dagsbudgeten skickades",
  "retention.pruned": "Gamla loggposter rensades",
};

/** Why the hub refused a sign-in (`auth.login_refused` payload.reason). Unknown reasons fall back. */
const LOGIN_REFUSAL_LABELS: Record<string, string> = {
  state: "inloggningen hade gått ut eller startats i en annan webbläsare",
  provider_error: "Google slutförde inte inloggningen",
  token: "svaret från Google gick inte att kontrollera",
  email_unverified: "e-postadressen är inte bekräftad hos Google",
  unknown_person: "personen finns inte i Stringer",
  deactivated: "kontot är avstängt",
  account_mismatch: "adressen är kopplad till ett annat Google-konto",
  rate_limited: "för många försök från samma adress",
};

export function loginRefusalLabel(reason: string): string {
  return LOGIN_REFUSAL_LABELS[reason] ?? "okänd orsak";
}

/** An activity row's label, made more precise from the payload where that says more (ids and codes only). */
export function activityLabel(e: { type: string; payload: Record<string, unknown> }): string {
  if (e.type === "slack.request_decided") {
    switch (e.payload.decision) {
      case "allow":
        return "En förfrågan från Slack: boten fick svara";
      case "deny":
        return "En förfrågan från Slack nekades";
      case "cancelled":
        return "En förfrågan från Slack stängdes – ägaren stängdes av";
    }
  }
  return eventLabel(e.type);
}

/** Never shows a raw type: an unknown (newer) type gets a neutral label. */
export function eventLabel(type: string): string {
  return (
    (EVENT_LABELS as Record<string, string>)[type] ??
    (ACCOUNT_EVENT_LABELS as Record<string, string>)[type] ??
    (TEAM_EVENT_LABELS as Record<string, string>)[type] ??
    (CONNECTOR_EVENT_LABELS as Record<string, string>)[type] ??
    (COLLABORATION_EVENT_LABELS as Record<string, string>)[type] ??
    (PROACTIVITY_EVENT_LABELS as Record<string, string>)[type] ??
    (IMPROVEMENT_EVENT_LABELS as Record<string, string>)[type] ??
    (SLACK_EVENT_LABELS as Record<string, string>)[type] ??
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

/** A delivered hand-over: waiting in the recipient's queue, or its run has started. */
export const HANDOFF_DELIVERY_LABELS: Record<HandoffDelivery, string> = {
  queued: "Levererad – väntar i kö",
  started: "Levererad – påbörjad",
};

export function exchangeStatusLabel(kind: ExchangeKind, status: ExchangeStatus, delivery: HandoffDelivery | null = null): string {
  if (kind === "handoff" && status === "running" && delivery) return HANDOFF_DELIVERY_LABELS[delivery];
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
    case "ask_bot_owner_inactive":
      return `${owner} är avstängd, så ${target} tar inte emot frågor eller överlämningar.`;
    case "ask_bot_transferred":
      return `${target} fick en ny ägare, så frågan eller överlämningen avslutades.`;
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
    case "memory_deferred":
      return "Dina egna meddelanden bedöms av det automatiska minnet när uppdraget är klart.";
    case "board_not_found":
      return "Inlägget finns inte längre på anslagstavlan.";
    case "board_conflict":
      return "Inlägget har redan tagits eller är klart.";
    case "scan_read_only":
      return "Under en genomsökning får boten bara läsa, inte ändra något.";
    case "scan_only":
      return "Förslag lämnas bara under en genomsökning.";
    case "primary_only":
      return "Bara din huvudbot har överblick över dina bots.";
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
  task: "Ärende",
};

export const BOARD_STATUS_LABELS: Record<BoardPostStatus, string> = {
  open: "Öppen",
  taken: "Tagen",
  review: "Väntar på kontroll",
  done: "Klar",
};

/** A task's status chip ("Fastnat" replaces it when the task is stuck). */
export const TASK_STATUS_LABELS: Record<BoardPostStatus, string> = {
  open: "Öppet",
  taken: "Pågår",
  review: "Väntar på kontroll",
  done: "Klart",
};

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: "Låg",
  normal: "Normal",
  high: "Hög",
  urgent: "Akut",
};

export const TASK_STUCK_LABELS: Record<TaskStuckReason, string> = {
  deadline: "Deadline har passerat",
  rejected: "Underkänt tre gånger – inga fler automatiska uppdrag",
  review_wait: "Har väntat på kontroll i mer än ett dygn",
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

// ---- proactivity: tiers, self-check, routines, triggers, suggestions, notifications ----------

export const TIER_LABELS: Record<ModelTier, string> = {
  light: "Lätt",
  standard: "Standard",
  heavy: "Tung",
};

export const TIER_ORDER: ModelTier[] = ["light", "standard", "heavy"];

/** One sentence per tier, for the bot's settings. */
export const TIER_HINTS: Record<ModelTier, string> = {
  light: "Snabb och billig modell för enkla frågor, sortering och genomsökningar.",
  standard: "Botens vanliga modell, som används när inget annat är valt.",
  heavy: "Den starkaste modellen, för planering, analys och svåra uppgifter.",
};

/** Why a task got its tier (the hub's `tierNote` says it in a sentence; this is the short form). */
export const TIER_REASON_LABELS: Record<TierReason, string> = {
  message_lock: "Du valde nivå för meddelandet",
  routine_lock: "Rutinen är låst till nivån",
  bot_lock: "Boten är låst",
  classified: "Vald efter vad du skrev",
  classify_failed: "Kunde inte bedömas – Standard",
  single_model: "Boten har bara en modell",
  demo_model: "Demomodellen bedömer inte – Standard",
  default: "Standard för den här sortens uppgift",
  light_task: "Lätt uppgift",
  owner_choice: "Du valde nivå när du godtog förslaget",
};

export const SELF_CHECK_MODE_LABELS: Record<SelfCheckMode, string> = {
  off: "Av",
  scheduled: "Schemalagt",
  always: "Alltid",
};

export const SELF_CHECK_MODE_HINTS: Record<SelfCheckMode, string> = {
  off: "Svaren levereras utan självgranskning.",
  scheduled: "Rutiner, webhooks och tavelbevakningar självgranskas innan svaret levereras – inget du skriver själv.",
  always: "Varje svar självgranskas innan det levereras, även när du skriver till boten. Kostar ett extra anrop per uppdrag.",
};

export const SELF_CHECK_STATUS_LABELS: Record<SelfCheckStatus, string> = {
  passed: "Godkänd vid självgranskning",
  corrected: "Rättad efter självgranskning",
  error: "Självgranskningen misslyckades – levererad ogranskad",
};

export const DELIVERY_LABELS: Record<RoutineDelivery, string> = {
  thread: "I botens tråd",
  updates: "Bara nya händelser",
  decision: "Bara när jag behöver agera",
  board: "På anslagstavlan",
  email: "Mejl till dig",
  slack: "I en Slack-kanal",
};

export const AUTOMATION_STATUS_LABELS: Record<AutomationRunStatus, string> = {
  queued: "I kö",
  running: "Arbetar",
  waiting: "Väntar på godkännande",
  completed: "Klar",
  failed: "Misslyckades",
  stopped: "Stoppad",
  skipped: "Hoppades över",
};

/**
 * Why a connector trigger is paused, in plain Swedish (M7 step C). The hub's `pauseNote` says what is
 * wrong for not_pollable and the last error for failures; the owner's own pause needs no reason.
 */
export function connectorPauseText(t: { paused: boolean; pausedReason: ConnectorTriggerPausedReason | null; pauseNote: string | null; connectorName: string }): string | null {
  if (!t.paused) return null;
  switch (t.pausedReason) {
    case "failures":
      return `Pausad efter tre misslyckade försök i rad.${t.pauseNote ? ` Senast: ${t.pauseNote}` : ""}`;
    case "not_pollable":
      return `Pausad: ${t.connectorName} går inte att kontrollera just nu.${t.pauseNote ? ` ${t.pauseNote}` : ""}`;
    case "owner":
    case null:
      return null;
  }
}

/** One poll's outcome (Visa kontroller). */
export const POLL_OUTCOME_LABELS: Record<ConnectorTriggerPollOutcome, string> = {
  ok: "Kontrollerad",
  baseline: "Började bevaka",
  needs_auth: "Behöver inloggning",
  refused: "Gick inte att kontrollera",
  failed: "Misslyckades",
};

/** Items a poll skipped, by reason (counts only). */
export const POLL_SKIP_LABELS: Record<string, string> = {
  filtered: "matchade inte",
  old: "fanns redan innan",
  loop: "egen kedja",
  over_limit: "över gränsen",
  no_id: "saknade id",
  baseline: "fanns redan",
};

/** A poll's error code in words; unknown codes are shown as they are (codes only, never the server's text). */
export const POLL_ERROR_LABELS: Record<string, string> = {
  needs_approval: "verktyget kräver godkännande",
  tool_blocked: "verktyget är blockerat för boten",
  not_reviewed: "verktyget är inte granskat av en admin",
  changed_since_review: "verktyget har ändrats sedan granskningen",
  not_read_tool: "verktyget är inte ett läsverktyg",
  forbidden: "verktyget är spärrat",
  connector_no_access: "boten har inte åtkomst till kopplingen",
  no_source: "kopplingen har ingen källa för triggers",
  needs_auth: "du behöver logga in i kopplingen igen",
  no_items: "hittade ingen lista i svaret",
  bad_result: "svaret gick inte att läsa",
  connector_error: "kopplingen svarade med ett fel",
};

export const SKIP_REASON_LABELS: Record<AutomationSkipReason, string> = {
  previous_active: "förra körningen pågick fortfarande",
  missed: "hubben var nere när det var dags",
  bot_paused: "boten var pausad",
  bot_archived: "boten var arkiverad",
  emergency_stop: "nödstoppet var på",
  budget: "dagsbudgeten var slut",
  no_model: "boten hade ingen modell",
  owner_inactive: "botens ägare var avstängd",
  cancelled: "körningen ställdes in",
  loop: "det kom från bevakningens egen kedja – det hade blivit en loop",
  over_limit: "fler än bevakningen får ta emot (mejl och filer: 20 per kontroll, 100 per dygn; tavlan: 20 i timmen)",
  stale: "boten var upptagen med annat för länge, så tiden hade gått",
};

export const PROACTIVE_SKIP_LABELS: Record<ProactiveSkipReason, string> = {
  previous_active: "En genomsökning pågår redan.",
  bot_paused: "Boten är pausad.",
  bot_archived: "Boten är arkiverad.",
  emergency_stop: "Nödstoppet är på.",
  budget: "Botens dagsbudget är slut.",
  no_model: "Boten har ingen modell.",
  proactive_budget: "Den proaktiva budgeten är slut för i dag.",
  owner_inactive: "Botens ägare är avstängd.",
};

export const ROUTINE_RUN_TRIGGER_LABELS: Record<RoutineRunTrigger, string> = {
  schedule: "Enligt schema",
  catch_up: "Ikappkörning",
  manual: "Kört för hand",
  slack: "Via Slack",
};

export const SUGGESTION_STATUS_LABELS: Record<SuggestionStatus, string> = {
  open: "Öppet",
  snoozed: "Senare",
  accepted: "Godtaget",
  dismissed: "Avfärdat",
  routine: "Blev en rutin",
};

export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  approval: "Godkännanden",
  connector_auth: "Appar som behöver loggas in igen",
  suggestion: "Nya förslag",
  run_failed: "Misslyckade uppdrag",
  routine_paused: "Rutiner som pausats efter fel",
  proactive_budget: "Proaktiv budget nådd",
  brief: "Morgonbrief",
  browser_login: "En bot ber dig logga in",
  improvement: "Förbättringsförslag från veckoreflektionen",
  trigger_paused: "Bevakningar och webhooks som pausats",
  bot_transferred: "En bot har flyttats till dig",
  budget_reached: "En bots dagsbudget är slut",
  budget_warning: "En bot har använt 80 % av dagsbudgeten",
  slack_external_bot: "En extern bot försökte prata med en bot i Slack",
};

export const BRIEF_KIND_LABELS: Record<BriefKind, string> = {
  model: "Skriven av huvudboten",
  template: "Sammanställd av Stringer",
  empty: "Inget nytt",
};

/** ISO weekdays, Monday first. */
/** A förslag from the weekly reflection, as a short status. */
export const IMPROVEMENT_STATUS_LABELS: Record<ImprovementStatus, string> = {
  open: "Väntar",
  snoozed: "Senare",
  accepted: "Godtaget",
  dismissed: "Avfärdat",
  undone: "Ångrat",
};

export const WEEKDAYS: { day: number; short: string; long: string }[] = [
  { day: 1, short: "Mån", long: "måndag" },
  { day: 2, short: "Tis", long: "tisdag" },
  { day: 3, short: "Ons", long: "onsdag" },
  { day: 4, short: "Tor", long: "torsdag" },
  { day: 5, short: "Fre", long: "fredag" },
  { day: 6, short: "Lör", long: "lördag" },
  { day: 7, short: "Sön", long: "söndag" },
];

/** Tool errors with their own Swedish explanation (the rest show the hub's text). */
export const TOOL_ERROR_LABELS: Partial<Record<ToolCallErrorCode, string>> = {
  ask_bot_owner_inactive: "Den andra botens ägare är avstängd, så boten tar inte emot frågor eller överlämningar.",
  ask_bot_transferred: "Den andra boten fick en ny ägare, så frågan eller överlämningen stängdes.",
  scan_read_only: "Under en genomsökning får boten bara läsa.",
  scan_only: "Förslag lämnas bara under en genomsökning.",
  primary_only: "Bara huvudboten har överblicken.",
  address_unverified:
    "Under en genomsökning öppnar boten bara adresser som någon har skrivit eller som stod i det den läste. Den här hade boten byggt själv, och ingen kunde tillfrågas.",
  skill_not_found: "Boten har ingen påslagen färdighet med det namnet.",
  skill_in_use: "Uppdraget använder redan en annan färdighet. En färdighet per uppdrag.",
  code_timeout: "Koden tog för lång tid och stoppades.",
  code_memory_limit: "Koden använde för mycket minne och stoppades.",
  reflection_read_only: "Under veckoreflektionen får boten bara läsa.",
  reflection_only: "Förbättringsförslag lämnas bara under veckoreflektionen.",
  tool_not_loaded: "Verktyget var inte framsökt i det här uppdraget.",
  tool_search_off: "Boten har alla verktyg laddade i det här uppdraget, så det finns inget att söka fram.",
};

/**
 * The browser's and the vault's error codes (milestone 5). The hub's own text says exactly what
 * happened (which address, which login), so it is kept; this line says what it means for you.
 */
export const BROWSER_ERROR_HINTS: Record<
  Extract<ToolCallErrorCode, `browser_${string}` | `vault_${string}`>,
  string
> = {
  browser_disabled: "Webbläsaren är avstängd för boten. Du slår på den under Inställningar → Webbläsare i botens panel.",
  browser_unavailable: "Webbläsaren finns inte på hubben just nu.",
  browser_blocked_address: "Adressen är spärrad: intern, hubben själv eller en domän som en admin har spärrat.",
  browser_busy: "En annan bot använde webbläsaren för länge, så boten slutade vänta.",
  browser_page_changed: "Sidan hade ändrats sedan den lästes eller godkändes, så inget gjordes.",
  browser_password_field: "Boten skriver aldrig i lösenordsfält. Lägg in inloggningen i valvet eller logga in själv.",
  browser_bankid: "Boten gör aldrig BankID. Den kan be dig logga in själv.",
  vault_not_allowed: "Valvet gav ingen inloggning: den saknas, boten får inte använda den eller sajten stämmer inte.",
  vault_no_fields: "Sidan hade inga inloggningsfält att fylla i.",
  vault_insecure_page: "Valvet fyller bara i inloggningar på sidor med https, så att lösenordet inte skickas okrypterat.",
};

export function browserErrorHint(code: ToolCallErrorCode | null): string | null {
  if (!code) return null;
  return (BROWSER_ERROR_HINTS as Record<string, string>)[code] ?? null;
}

export const BROWSER_LOGIN_STATUS_LABELS: Record<BrowserLoginStatus, string> = {
  pending: "Väntar på dig",
  done: "Inloggad",
  cancelled: "Avbruten",
  expired: "Gick ut",
};

export const BROWSER_STATE_LABELS: Record<BrowserProfileStatus["state"], string> = {
  closed: "Stängd",
  idle: "Ledig",
  busy: "Används",
};

export const VAULT_OUTCOME_LABELS: Record<VaultUsage["outcome"], string> = {
  filled: "Ifylld",
  denied: "Nekad av dig",
  refused: "Stoppad",
};
