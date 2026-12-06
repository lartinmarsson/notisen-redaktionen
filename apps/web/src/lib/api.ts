import type {
  ActivityResponse,
  AdminConnectorResponse,
  AdminConnectorsResponse,
  BotConnectorResponse,
  ConnectorAccess,
  ConnectorResponse,
  ConnectorsResponse,
  ConnectorToolResponse,
  ConnectorToolsResponse,
  ConnectRequest,
  ConnectResponse,
  CreateConnectorRequest,
  ReviewConnectorToolRequest,
  SyncConnectorResponse,
  UpdateConnectorRequest,
  ApprovalResponse,
  ApprovalsResponse,
  ApprovalStatus,
  BotPublicResponse,
  BotResponse,
  BotsResponse,
  BotToolResponse,
  BotToolsResponse,
  ColleagueBotsResponse,
  CreateBotRequest,
  CreateProviderRequest,
  DecideApprovalRequest,
  DevUsersResponse,
  ErrorBody,
  FeedbackRequest,
  FeedbackResponse,
  MemoryNoteResponse,
  MemoryResponse,
  MemoryScope,
  MeResponse,
  MessagesResponse,
  ModelResponse,
  ModelsResponse,
  OkResponse,
  OutboxResponse,
  ProviderResponse,
  ProvidersResponse,
  RunDetailResponse,
  RunsResponse,
  SearchMessagesResponse,
  SendMessageRequest,
  SendMessageResponse,
  SettingsResponse,
  CreateConnectorResponse,
  ConnectorUsageResponse,
  StopRunResponse,
  SyncModelsResponse,
  UpdateBotRequest,
  UpdateModelRequest,
  UpdateProviderRequest,
  UpdateSettingsRequest,
  UpdateToolRuleRequest,
  AskAccessResponse,
  AskEntryRule,
  AssignBoardPostResponse,
  BoardCommentResponse,
  BoardPostKind,
  BoardPostResponse,
  BoardPostsResponse,
  BoardPostStatus,
  CreateBoardPostRequest,
  CreateGroupRequest,
  GroupResponse,
  GroupsResponse,
  SendGroupMessageResponse,
  UpdateBoardPostRequest,
  UpdateGroupRequest,
  AskPolicy,
  CreateAskEntryRequest,
  DecideExchangePermissionRequest,
  ExchangeResponse,
  ExchangesResponse,
  InboxResponse,
  UsersResponse,
} from "@redaktionen/shared";

/**
 * All REST calls go to `/api/*` on the app's own origin; Next.js proxies them to the hub
 * (next.config.ts). The browser therefore only ever holds a first-party cookie for this host.
 */
const BASE = "/api";

export const MESSAGES_PAGE_SIZE = 50;
export const BOARD_PAGE_SIZE = 30;

/** Filters on the board's list (GET /board). */
export type BoardFilters = { status?: BoardPostStatus; kind?: BoardPostKind; area?: string; q?: string };

/** Where a page of the thread starts: the newest messages ({}), or before / after / around an id. */
export type MessagesPageParam = { before?: string; after?: string; around?: string };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Validation errors on tool arguments: JSON pointer per problem ("/message/subject"). */
    readonly fields: { path: string; message: string }[] = [],
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function isErrorBody(value: unknown): value is ErrorBody {
  if (typeof value !== "object" || value === null || !("error" in value)) return false;
  const err = (value as { error: unknown }).error;
  return typeof err === "object" && err !== null && "message" in err && "code" in err;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "network", "Kunde inte nå Hubben. Kontrollera nätverket och att Hubben är igång.");
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    if (isErrorBody(data)) throw new ApiError(res.status, data.error.code, data.error.message, data.error.fields ?? []);
    if (res.status >= 500) {
      throw new ApiError(res.status, "unreachable", "Hubben svarar inte just nu. Försök igen om en stund.");
    }
    throw new ApiError(res.status, "unknown", `Något gick fel (HTTP ${res.status}).`);
  }
  return data as T;
}

const get = <T>(path: string) => request<T>("GET", path);
const post = <T>(path: string, body?: unknown) => request<T>("POST", path, body);
const patch = <T>(path: string, body: unknown) => request<T>("PATCH", path, body);
const put = <T>(path: string, body: unknown) => request<T>("PUT", path, body);
const del = <T>(path: string, body?: unknown) => request<T>("DELETE", path, body);

function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : "";
}

export const api = {
  // auth & system
  devUsers: () => get<DevUsersResponse>("/auth/dev-users"),
  devLogin: (userId: string) => post<MeResponse>("/auth/dev-login", { userId }),
  me: () => get<MeResponse>("/auth/me"),
  users: () => get<UsersResponse>("/users"),
  logout: () => post<OkResponse>("/auth/logout"),
  settings: () => get<SettingsResponse>("/settings"),
  models: () => get<ModelsResponse>("/models"),
  outbox: () => get<OutboxResponse>("/dev/outbox"),

  // bots
  bots: () => get<BotsResponse>("/bots"),
  colleagueBots: () => get<ColleagueBotsResponse>("/bots/colleagues"),
  bot: (id: string) => get<BotResponse | BotPublicResponse>(`/bots/${id}`),
  createBot: (body: CreateBotRequest) => post<BotResponse>("/bots", body),
  updateBot: (id: string, body: UpdateBotRequest) => patch<BotResponse>(`/bots/${id}`, body),
  pauseBot: (id: string) => post<OkResponse>(`/bots/${id}/pause`),
  resumeBot: (id: string) => post<OkResponse>(`/bots/${id}/resume`),
  archiveBot: (id: string) => post<BotResponse>(`/bots/${id}/archive`),
  unarchiveBot: (id: string) => post<BotResponse>(`/bots/${id}/unarchive`),
  deleteBot: (id: string, confirmName: string) => del<OkResponse>(`/bots/${id}`, { confirmName }),
  markRead: (id: string) => post<OkResponse>(`/bots/${id}/read`),
  tools: (id: string) => get<BotToolsResponse>(`/bots/${id}/tools`),
  updateTool: (id: string, tool: string, body: UpdateToolRuleRequest) =>
    put<BotToolResponse>(`/bots/${id}/tools/${encodeURIComponent(tool)}`, body),

  // thread
  /** One page of the thread; at most one of before / after / around (see MessagesPageParam). */
  messages: (botId: string, page: MessagesPageParam = {}) =>
    get<MessagesResponse>(`/bots/${botId}/messages${qs({ ...page, limit: MESSAGES_PAGE_SIZE })}`),
  searchMessages: (botId: string, q: string) =>
    get<SearchMessagesResponse>(`/bots/${botId}/messages/search${qs({ q, limit: 30 })}`),
  sendMessage: (botId: string, body: SendMessageRequest) =>
    post<SendMessageResponse>(`/bots/${botId}/messages`, body),
  feedback: (messageId: string, body: FeedbackRequest) =>
    post<FeedbackResponse>(`/messages/${messageId}/feedback`, body),

  // runs & activity
  runs: (botId: string) => get<RunsResponse>(`/bots/${botId}/runs${qs({ limit: 30 })}`),
  run: (runId: string) => get<RunDetailResponse>(`/runs/${runId}`),
  stopRun: (runId: string) => post<StopRunResponse>(`/runs/${runId}/stop`),
  botEvents: (botId: string, cursor?: string) =>
    get<ActivityResponse>(`/bots/${botId}/events${qs({ cursor, limit: 50 })}`),

  // approvals
  approvals: (params: { status?: ApprovalStatus; botId?: string }) =>
    get<ApprovalsResponse>(`/approvals${qs(params)}`),
  decide: (id: string, body: DecideApprovalRequest) => post<ApprovalResponse>(`/approvals/${id}/decision`, body),

  // bot asks bot: exchanges, who may ask, and everything waiting for you
  exchange: (id: string) => get<ExchangeResponse>(`/exchanges/${id}`),
  decideExchange: (id: string, body: DecideExchangePermissionRequest) =>
    post<ExchangeResponse>(`/exchanges/${id}/permission`, body),
  botExchanges: (botId: string, params: { direction?: "incoming" | "outgoing"; kind?: "ask" | "handoff"; before?: string }) =>
    get<ExchangesResponse>(`/bots/${botId}/exchanges${qs({ ...params, limit: 30 })}`),
  askAccess: (botId: string) => get<AskAccessResponse>(`/bots/${botId}/ask-access`),
  setAskPolicy: (botId: string, policy: AskPolicy) => put<AskAccessResponse>(`/bots/${botId}/ask-access`, { policy }),
  addAskEntry: (botId: string, body: CreateAskEntryRequest) =>
    post<AskAccessResponse>(`/bots/${botId}/ask-access/entries`, body),
  updateAskEntry: (botId: string, entryId: string, rule: AskEntryRule) =>
    patch<AskAccessResponse>(`/bots/${botId}/ask-access/entries/${entryId}`, { rule }),
  deleteAskEntry: (botId: string, entryId: string) =>
    del<AskAccessResponse>(`/bots/${botId}/ask-access/entries/${entryId}`),
  inbox: () => get<InboxResponse>("/inbox"),

  // the board (anslagstavlan): one for the whole team
  board: (params: BoardFilters & { before?: string }) =>
    get<BoardPostsResponse>(`/board${qs({ ...params, limit: BOARD_PAGE_SIZE })}`),
  boardPost: (id: string) => get<BoardPostResponse>(`/board/${id}`),
  createBoardPost: (body: CreateBoardPostRequest) => post<BoardPostResponse>("/board", body),
  commentBoardPost: (id: string, text: string) => post<BoardCommentResponse>(`/board/${id}/comments`, { text }),
  updateBoardPost: (id: string, body: UpdateBoardPostRequest) => patch<BoardPostResponse>(`/board/${id}`, body),
  deleteBoardPost: (id: string) => del<OkResponse>(`/board/${id}`),
  assignBoardPost: (id: string, botId: string) => post<AssignBoardPostResponse>(`/board/${id}/assign`, { botId }),

  // group chats: one person and 2–6 of their own bots
  groups: () => get<GroupsResponse>("/groups"),
  group: (id: string) => get<GroupResponse>(`/groups/${id}`),
  createGroup: (body: CreateGroupRequest) => post<GroupResponse>("/groups", body),
  updateGroup: (id: string, body: UpdateGroupRequest) => patch<GroupResponse>(`/groups/${id}`, body),
  deleteGroup: (id: string) => del<OkResponse>(`/groups/${id}`),
  addGroupMember: (id: string, botId: string) => post<GroupResponse>(`/groups/${id}/members`, { botId }),
  removeGroupMember: (id: string, botId: string) => del<GroupResponse>(`/groups/${id}/members/${botId}`),
  groupMessages: (id: string, page: MessagesPageParam = {}) =>
    get<MessagesResponse>(`/groups/${id}/messages${qs({ ...page, limit: MESSAGES_PAGE_SIZE })}`),
  searchGroupMessages: (id: string, q: string) =>
    get<SearchMessagesResponse>(`/groups/${id}/messages/search${qs({ q, limit: 30 })}`),
  sendGroupMessage: (id: string, body: SendMessageRequest) => post<SendGroupMessageResponse>(`/groups/${id}/messages`, body),
  markGroupRead: (id: string) => post<GroupResponse>(`/groups/${id}/read`),
  stopGroup: (id: string) => post<GroupResponse>(`/groups/${id}/stop`),

  // connectors ("Koppla appar"): every connector with your own status
  connectors: () => get<ConnectorsResponse>("/connectors"),
  connect: (id: string, body: ConnectRequest = {}) => post<ConnectResponse>(`/connectors/${id}/connect`, body),
  disconnect: (id: string) => del<ConnectorResponse>(`/connectors/${id}/connection`),
  setBotConnectorAccess: (botId: string, connectorId: string, access: ConnectorAccess) =>
    put<BotConnectorResponse>(`/bots/${botId}/connectors/${connectorId}`, { access }),

  // memory
  memory: (params: { botId?: string; scope?: MemoryScope }) => get<MemoryResponse>(`/memory${qs(params)}`),
  updateMemory: (id: string, text: string) => patch<MemoryNoteResponse>(`/memory/${id}`, { text }),
  deleteMemory: (id: string) => del<OkResponse>(`/memory/${id}`),

  // admin
  admin: {
    settings: () => get<SettingsResponse>("/admin/settings"),
    updateSettings: (body: UpdateSettingsRequest) => patch<SettingsResponse>("/admin/settings", body),
    emergencyStop: (active: boolean) => post<SettingsResponse>("/admin/emergency-stop", { active }),
    providers: () => get<ProvidersResponse>("/admin/providers"),
    createProvider: (body: CreateProviderRequest) => post<ProviderResponse>("/admin/providers", body),
    updateProvider: (id: string, body: UpdateProviderRequest) =>
      patch<ProviderResponse>(`/admin/providers/${id}`, body),
    deleteProvider: (id: string) => del<OkResponse>(`/admin/providers/${id}`),
    syncModels: (id: string) => post<SyncModelsResponse>(`/admin/providers/${id}/sync-models`),
    models: () => get<ModelsResponse>("/admin/models"),
    updateModel: (id: string, body: UpdateModelRequest) => patch<ModelResponse>(`/admin/models/${id}`, body),
    connectors: () => get<AdminConnectorsResponse>("/admin/connectors"),
    createConnector: (body: CreateConnectorRequest) => post<CreateConnectorResponse>("/admin/connectors", body),
    connectorUsage: (id: string) => get<ConnectorUsageResponse>(`/admin/connectors/${id}/usage`),
    updateConnector: (id: string, body: UpdateConnectorRequest) =>
      patch<AdminConnectorResponse>(`/admin/connectors/${id}`, body),
    deleteConnector: (id: string) => del<OkResponse>(`/admin/connectors/${id}`),
    syncConnector: (id: string) => post<SyncConnectorResponse>(`/admin/connectors/${id}/sync`),
    connectorTools: (id: string) => get<ConnectorToolsResponse>(`/admin/connectors/${id}/tools`),
    reviewTool: (connectorId: string, toolId: string, body: ReviewConnectorToolRequest) =>
      patch<ConnectorToolResponse>(`/admin/connectors/${connectorId}/tools/${toolId}`, body),
  },
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return "Något gick fel. Försök igen.";
}
