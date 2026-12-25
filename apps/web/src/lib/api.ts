import type {
  ModelQuotaPlan,
  FollowupsResponse,
  AdminBotActionRequest,
  AdminBotResponse,
  AdminBotsActionRequest,
  AdminBotsResponse,
  AdminUserBotsResponse,
  BotNameConflict,
  BotStatus,
  SetSubstituteRequest,
  SubstituteApprovalsResponse,
  SubstituteResponse,
  SubstitutesResponse,
  TransferBotsRequest,
  TransferBotsResponse,
  AdminUserResponse,
  AdminUsersResponse,
  AuthConfigResponse,
  CreateUserRequest,
  UpdateUserRequest,
  ConnectSlackRequest,
  SlackConnectionResponse,
  SlackIdentityResponse,
  SlackRequestResponse,
  SlackThreadDetailResponse,
  SlackThreadResponse,
  SlackExternalBotResponse,
  SlackExternalBotsResponse,
  SlackWorkspaceBotsResponse,
  SlackThreadsResponse,
  SlackUnreadResponse,
  SaveSlackWorkspaceRequest,
  SlackInstallResponse,
  SlackInstallStatusResponse,
  SlackWorkspaceResponse,
  AcceptImprovementRequest,
  BotMetricsResponse,
  ImprovementChange,
  ImprovementResponse,
  ImprovementsResponse,
  ImprovementStatus,
  InstructionVersionsResponse,
  ReflectionResponse,
  ReflectionSettingsResponse,
  ReflectionsResponse,
  ReviewSettingsResponse,
  ToolWishesResponse,
  ToolWishResponse,
  UpdateReflectionSettingsRequest,
  AutomationsResponse,
  CreateSkillRequest,
  PreviewRoutineResponse,
  RoutineSchedule,
  RunSkillResponse,
  SkillDraftResponse,
  SkillResponse,
  SkillsResponse,
  SkillVersionsResponse,
  UpdateSkillRequest,
  WorkspaceFileResponse,
  WorkspaceResponse,
  BlockedDomainResponse,
  BlockedDomainsResponse,
  BrowserLoginResponse,
  BrowserLoginsResponse,
  BrowserSiteRulesResponse,
  BrowserStatusResponse,
  CreateVaultLoginRequest,
  UpdateVaultLoginRequest,
  VaultAccess,
  VaultLoginResponse,
  VaultResponse,
  VaultUsageResponse,
  ActivityResponse,
  AcceptConnectorToolsResponse,
  AdminConnectorResponse,
  AdminConnectorsResponse,
  BotConnectorResponse,
  ConnectorAccess,
  ConnectorWriteRule,
  ConnectorResponse,
  ConnectorsResponse,
  ConnectorToolResponse,
  ConnectorToolsResponse,
  ConnectRequest,
  ConnectResponse,
  GoogleWorkspaceConnect,
  GoogleWorkspaceStatus,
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
  ReportDecision,
  ImportMemoryResponse,
  CreateMemoryRequest,
  UpdateMemoryRequest,
  MemoryNoteResponse,
  MemoryResponse,
  MemoryScope,
  MemoryState,
  MeResponse,
  MessagesResponse,
  ModelResponse,
  ModelsResponse,
  OkResponse,
  DeviceRequest,
  LinkedDevice,
  OutboxResponse,
  ProviderResponse,
  ProvidersResponse,
  QueuedMessageResponse,
  QueuedMessagesResponse,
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
  CreateBoardTaskRequest,
  VerifyBoardTaskRequest,
  CreateGroupRequest,
  GroupResponse,
  GroupsResponse,
  BotSectionResponse,
  BotSectionsResponse,
  CreateBotSectionRequest,
  OrderBotSectionsRequest,
  UpdateBotSectionRequest,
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
  AcceptSuggestionRequest,
  BoardTriggerEventsResponse,
  BotTriggerSourcesResponse,
  ConnectorTriggerEventsResponse,
  ConnectorTriggerKind,
  ConnectorTriggerPollResponse,
  ConnectorTriggerPollsResponse,
  ConnectorTriggerResponse,
  ConnectorTriggersResponse,
  CreateConnectorTriggerRequest,
  PutTriggerSourceRequest,
  TestTriggerSourceRequest,
  TestTriggerSourceResponse,
  TriggerSourceResponse,
  TriggerSourcesResponse,
  UpdateConnectorTriggerRequest,
  BoardTriggerResponse,
  BoardTriggersResponse,
  BotNotificationSettingsRequest,
  BriefResponse,
  BriefsResponse,
  CreateBoardTriggerRequest,
  CreateRoutineRequest,
  CreateWebhookRequest,
  DismissSuggestionRequest,
  DismissSuggestionResponse,
  NotificationSettingsResponse,
  NotificationsResponse,
  ParseRoutineResponse,
  RoutineResponse,
  RoutineRunResponse,
  RoutineRunsResponse,
  RoutinesResponse,
  ScanRunsResponse,
  ScanSettingsResponse,
  StartScanResponse,
  SuggestionResponse,
  SuggestionRoutineResponse,
  SuggestionRuleResponse,
  SuggestionRulesResponse,
  SuggestionsResponse,
  SuggestionStatus,
  UnreadCountResponse,
  UpdateBoardTriggerRequest,
  UpdateNotificationSettingsRequest,
  UpdateRoutineRequest,
  UpdateScanSettingsRequest,
  UpdateWebhookRequest,
  WebhookEventResponse,
  WebhookEventsResponse,
  WebhookResponse,
  WebhookSecretResponse,
  WebhooksResponse,
  PushDeviceResponse,
  PushDevicesResponse,
  PushPublicKeyResponse,
  PushSubscribeRequest,
  PushTestResponse,
} from "@redaktionen/shared";

/**
 * All REST calls go to `/api/*` on the app's own origin; Next.js proxies them to the hub
 * (next.config.ts). The browser therefore only ever holds a first-party cookie for this host.
 */
const BASE = "/api";

export const MESSAGES_PAGE_SIZE = 50;
export const BOARD_PAGE_SIZE = 30;

export type SlackWatchStatus = {
  eligible: boolean;
  connected: boolean;
  configured: boolean;
  channel: string | null;
  label: string | null;
  lastEventAt: string | null;
  status: "off" | "connected" | "connecting" | "error" | "paused";
};

/** Filters on the board's list (GET /board). */
export type BoardFilters = { status?: BoardPostStatus; kind?: BoardPostKind; area?: string; q?: string };

/** Filters on the admin's list of bots (GET /admin/bots); the booleans go as "true"/"false". */
export type AdminBotFilters = { q?: string; ownerId?: string; status?: BotStatus; archived?: boolean; paused?: boolean; ownerActive?: boolean };

type QuotaWindow = { remaining: number; resetAt: string | null } | null;
export type ModelQuota = {
  measuredAt: string;
  accounts: { provider: "codex" | "claude"; slot: number; fiveHour: QuotaWindow; week: QuotaWindow }[];
};
export type UsageDays = 1 | 7 | 30;
export type AdminBotUsage = {
  botId: string; name: string; runs: number; tokensIn: number; tokensOut: number; costUsd: number; fallbacks: number;
};

/** Where a page of the thread starts: the newest messages ({}), or before / after / around an id. */
export type MessagesPageParam = { before?: string; after?: string; around?: string };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Validation errors on tool arguments: JSON pointer per problem ("/message/subject"). */
    readonly fields: { path: string; message: string }[] = [],
    /** M8 step A, 409 `bot_name_taken`: the bots whose names the receiver already uses, each with a free name. */
    readonly nameConflicts: BotNameConflict[] = [],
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

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      signal,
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
    if (isErrorBody(data)) {
      throw new ApiError(res.status, data.error.code, data.error.message, data.error.fields ?? [], data.error.nameConflicts ?? []);
    }
    if (res.status >= 500) {
      throw new ApiError(res.status, "unreachable", "Hubben svarar inte just nu. Försök igen om en stund.");
    }
    throw new ApiError(res.status, "unknown", `Något gick fel (HTTP ${res.status}).`);
  }
  return data as T;
}

const get = <T>(path: string, signal?: AbortSignal) => request<T>("GET", path, undefined, signal);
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
  // N-01: web push on this device
  pushPublicKey: () => get<PushPublicKeyResponse>("/push/public-key"),
  pushSubscribe: (body: PushSubscribeRequest) => post<PushDeviceResponse>("/push/subscribe", body),
  pushStatus: (body: PushSubscribeRequest) => post<{ deviceId: string | null }>("/push/status", body),
  pushUnsubscribe: (endpoint: string) => del<OkResponse>("/push/subscribe", { endpoint }),
  pushDevices: () => get<PushDevicesResponse>("/push/devices"),
  removePushDevice: (id: string) => del<OkResponse>(`/push/devices/${id}`),
  pushTest: (deviceId?: string) =>
    post<PushTestResponse>(deviceId ? `/push/devices/${deviceId}/test` : "/push/test"),
  // auth & system
  /** Public: how the login page signs people in (dev picker or Google). */
  authConfig: () => get<AuthConfigResponse>("/auth/config"),
  inspectDevice: (code: string) => post<DeviceRequest>("/auth/device/inspect", { code }),
  decideDevice: (code: string, confirmation: string, approve: boolean) =>
    post<OkResponse>("/auth/device/decide", { code, confirmation, approve }),
  devices: () => get<{ devices: LinkedDevice[] }>("/auth/devices"),
  revokeDevice: (id: string) => del<OkResponse>(`/auth/devices/${id}`),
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
  /** Speed: the hub opens the bot's connector sessions while you write (204, no body). */
  warmBot: (id: string) => post<null>(`/bots/${id}/warm`),
  tools: (id: string) => get<BotToolsResponse>(`/bots/${id}/tools`),
  updateTool: (id: string, tool: string, body: UpdateToolRuleRequest) =>
    put<BotToolResponse>(`/bots/${id}/tools/${encodeURIComponent(tool)}`, body),

  // thread
  relayPreview: (botId: string, ids: string[]) =>
    post<import("@redaktionen/shared").RelayPreview>(`/bots/${botId}/relay-preview`, { ids }),
  /** One page of the thread; at most one of before / after / around (see MessagesPageParam). */
  messages: (botId: string, page: MessagesPageParam = {}) =>
    get<MessagesResponse>(`/bots/${botId}/messages${qs({ ...page, limit: MESSAGES_PAGE_SIZE })}`),
  searchMessages: (botId: string, q: string) =>
    get<SearchMessagesResponse>(`/bots/${botId}/messages/search${qs({ q, limit: 30 })}`),
  sendMessage: (botId: string, body: SendMessageRequest) =>
    post<SendMessageResponse>(`/bots/${botId}/messages`, body),
  queuedMessages: (botId: string, signal?: AbortSignal) => get<QueuedMessagesResponse>(`/bots/${botId}/queued-messages`, signal),
  editQueuedMessage: (botId: string, id: string, text: string, expectedUpdatedAt: string) =>
    patch<QueuedMessageResponse>(`/bots/${botId}/queued-messages/${id}`, { text, expectedUpdatedAt }),
  cancelQueuedMessage: (botId: string, id: string, expectedUpdatedAt: string) =>
    del<QueuedMessageResponse>(`/bots/${botId}/queued-messages/${id}${qs({ expectedUpdatedAt })}`),
  feedback: (messageId: string, body: FeedbackRequest) =>
    post<FeedbackResponse>(`/messages/${messageId}/feedback`, body),
  decideReport: (botId: string, messageId: string, choice: string, instruction?: string) =>
    post<{ decision: ReportDecision }>(`/bots/${botId}/reports/${messageId}/decision`,
      choice === "other" ? { choice, instruction } : { choice }),

  // runs & activity
  runs: (botId: string) => get<RunsResponse>(`/bots/${botId}/runs${qs({ limit: 30, summary: "1" })}`),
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
  createBoardTask: (body: CreateBoardTaskRequest) => post<BoardPostResponse>("/board/tasks", body),
  verifyBoardTask: (id: string, body: VerifyBoardTaskRequest) => post<BoardPostResponse>(`/board/${id}/verify`, body),

  // sections: the person's own headings for sorting their bots in the sidebar
  sections: () => get<BotSectionsResponse>("/bot-sections"),
  createSection: (body: CreateBotSectionRequest) => post<BotSectionResponse>("/bot-sections", body),
  renameSection: (id: string, body: UpdateBotSectionRequest) => patch<BotSectionResponse>(`/bot-sections/${id}`, body),
  orderSections: (body: OrderBotSectionsRequest) => put<BotSectionsResponse>("/bot-sections/order", body),
  deleteSection: (id: string) => del<OkResponse>(`/bot-sections/${id}`),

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
  googleWorkspace: () => get<GoogleWorkspaceStatus>("/connectors/google-workspace"),
  connectGoogleWorkspace: (body: GoogleWorkspaceConnect) =>
    post<{ authorizationUrl: string }>("/connectors/google-workspace/connect", body),
  connect: (id: string, body: ConnectRequest = {}) => post<ConnectResponse>(`/connectors/${id}/connect`, body),
  disconnect: (id: string) => del<ConnectorResponse>(`/connectors/${id}/connection`),
  /** Your own name for the account you connected; null clears it. */
  setAccountLabel: (id: string, label: string | null) => patch<ConnectorResponse>(`/connectors/${id}/connection`, { label }),
  /** writeRule "allow" = "Läsa och skriva utan att fråga" (only with access read_write); left out = ask. */
  setBotConnectorAccess: (botId: string, connectorId: string, access: ConnectorAccess, writeRule: ConnectorWriteRule = "ask") =>
    put<BotConnectorResponse>(`/bots/${botId}/connectors/${connectorId}`, { access, writeRule }),

  // everything automatic, own groups and the schedule preview (M5 step C)
  automations: (days = 7) => get<AutomationsResponse>(`/automations${qs({ days })}`),
  previewRoutine: (botId: string, schedule: RoutineSchedule) => post<PreviewRoutineResponse>(`/bots/${botId}/routines/preview`, { schedule }),

  // skills (R-09, R-10)
  skills: (botId: string) => get<SkillsResponse>(`/bots/${botId}/skills`),
  createSkill: (botId: string, body: CreateSkillRequest) => post<SkillResponse>(`/bots/${botId}/skills`, body),
  updateSkill: (botId: string, id: string, body: UpdateSkillRequest) => patch<SkillResponse>(`/bots/${botId}/skills/${id}`, body),
  deleteSkill: (botId: string, id: string) => del<null>(`/bots/${botId}/skills/${id}`),
  skillVersions: (botId: string, id: string) => get<SkillVersionsResponse>(`/bots/${botId}/skills/${id}/versions`),
  restoreSkill: (botId: string, id: string, version: number) => post<SkillResponse>(`/bots/${botId}/skills/${id}/restore`, { version }),
  runSkill: (botId: string, id: string, input?: string) => post<RunSkillResponse>(`/bots/${botId}/skills/${id}/run`, input ? { input } : {}),
  skillDraft: (runId: string) => post<SkillDraftResponse>(`/runs/${runId}/skill-draft`),

  // self-improvement (milestone 6)
  reviewSettings: () => get<ReviewSettingsResponse>("/review/settings"),
  updateReviewSettings: (reviewModelId: string | null) => put<ReviewSettingsResponse>("/review/settings", { reviewModelId }),
  reflection: (botId: string) => get<ReflectionSettingsResponse>(`/bots/${botId}/reflection`),
  updateReflection: (botId: string, body: UpdateReflectionSettingsRequest) => patch<ReflectionSettingsResponse>(`/bots/${botId}/reflection`, body),
  runReflection: (botId: string) => post<ReflectionResponse>(`/bots/${botId}/reflection/run`),
  reflections: (botId: string, limit = 20) => get<ReflectionsResponse>(`/bots/${botId}/reflections${qs({ limit })}`),
  improvements: (botId: string, status?: ImprovementStatus) => get<ImprovementsResponse>(`/bots/${botId}/improvements${qs({ status })}`),
  improvement: (id: string) => get<ImprovementResponse>(`/improvements/${id}`),
  acceptImprovement: (id: string, change?: ImprovementChange) =>
    post<ImprovementResponse>(`/improvements/${id}/accept`, (change ? { change } : {}) satisfies AcceptImprovementRequest),
  dismissImprovement: (id: string, reason?: string | null) => post<ImprovementResponse>(`/improvements/${id}/dismiss`, reason ? { reason } : {}),
  snoozeImprovement: (id: string, until?: string) => post<ImprovementResponse>(`/improvements/${id}/snooze`, until ? { until } : {}),
  undoImprovement: (id: string) => post<ImprovementResponse>(`/improvements/${id}/undo`),
  instructionVersions: (botId: string) => get<InstructionVersionsResponse>(`/bots/${botId}/instructions/versions`),
  restoreInstructions: (botId: string, version: number) => post<BotResponse>(`/bots/${botId}/instructions/restore`, { version }),
  metrics: (botId: string, days: 7 | 30 | 90) => get<BotMetricsResponse>(`/bots/${botId}/metrics${qs({ days })}`),

  // the workspace (V-07)
  workspace: (path?: string) => get<WorkspaceResponse>(`/workspace${qs({ path })}`),

  // routines (R-01–R-05)
  parseRoutine: (botId: string, text: string) => post<ParseRoutineResponse>(`/bots/${botId}/routines/parse`, { text }),
  routines: (botId: string) => get<RoutinesResponse>(`/bots/${botId}/routines`),
  createRoutine: (botId: string, body: CreateRoutineRequest) => post<RoutineResponse>(`/bots/${botId}/routines`, body),
  updateRoutine: (id: string, body: UpdateRoutineRequest) => patch<RoutineResponse>(`/routines/${id}`, body),
  deleteRoutine: (id: string) => del<OkResponse>(`/routines/${id}`),
  // follow-ups the bot booked for itself (schedule_followup)
  followups: (botId: string) => get<FollowupsResponse>(`/bots/${botId}/followups`),
  deleteFollowup: (id: string) => del<OkResponse>(`/followups/${id}`),
  pauseRoutine: (id: string) => post<RoutineResponse>(`/routines/${id}/pause`),
  resumeRoutine: (id: string) => post<RoutineResponse>(`/routines/${id}/resume`),
  runRoutine: (id: string) => post<RoutineRunResponse>(`/routines/${id}/run`),
  routineRuns: (id: string) => get<RoutineRunsResponse>(`/routines/${id}/runs${qs({ limit: 30 })}`),
  slackWatch: (id: string) => get<SlackWatchStatus>(`/routines/${id}/slack-watch`),
  connectSlackWatch: (id: string, body: { teamId: string; appId: string; appToken: string }) =>
    post<SlackWatchStatus>(`/routines/${id}/slack-watch`, body),
  disconnectSlackWatch: (id: string) => del<unknown>(`/routines/${id}/slack-watch`),

  // webhook triggers (R-06, R-07)
  webhooks: (botId: string) => get<WebhooksResponse>(`/bots/${botId}/webhooks`),
  createWebhook: (botId: string, body: CreateWebhookRequest) => post<WebhookSecretResponse>(`/bots/${botId}/webhooks`, body),
  updateWebhook: (id: string, body: UpdateWebhookRequest) => patch<WebhookResponse>(`/webhooks/${id}`, body),
  deleteWebhook: (id: string) => del<OkResponse>(`/webhooks/${id}`),
  rotateWebhook: (id: string) => post<WebhookSecretResponse>(`/webhooks/${id}/rotate`),
  pauseWebhook: (id: string) => post<WebhookResponse>(`/webhooks/${id}/pause`),
  resumeWebhook: (id: string) => post<WebhookResponse>(`/webhooks/${id}/resume`),
  testWebhook: (id: string) => post<WebhookEventResponse>(`/webhooks/${id}/test`, {}),
  webhookEvents: (id: string) => get<WebhookEventsResponse>(`/webhooks/${id}/events${qs({ limit: 30 })}`),

  // board triggers (R-08)
  boardTriggers: (botId: string) => get<BoardTriggersResponse>(`/bots/${botId}/board-triggers`),
  createBoardTrigger: (botId: string, body: CreateBoardTriggerRequest) =>
    post<BoardTriggerResponse>(`/bots/${botId}/board-triggers`, body),
  updateBoardTrigger: (id: string, body: UpdateBoardTriggerRequest) => patch<BoardTriggerResponse>(`/board-triggers/${id}`, body),
  deleteBoardTrigger: (id: string) => del<OkResponse>(`/board-triggers/${id}`),
  pauseBoardTrigger: (id: string) => post<BoardTriggerResponse>(`/board-triggers/${id}/pause`),
  resumeBoardTrigger: (id: string) => post<BoardTriggerResponse>(`/board-triggers/${id}/resume`),
  boardTriggerEvents: (id: string) => get<BoardTriggerEventsResponse>(`/board-triggers/${id}/events${qs({ limit: 30 })}`),
  // Connector triggers (M7 step C, R-08): new mail, new file.
  connectorTriggers: (botId: string) => get<ConnectorTriggersResponse>(`/bots/${botId}/connector-triggers`),
  connectorTriggerSources: (botId: string) => get<BotTriggerSourcesResponse>(`/bots/${botId}/connector-trigger-sources`),
  createConnectorTrigger: (botId: string, body: CreateConnectorTriggerRequest) =>
    post<ConnectorTriggerResponse>(`/bots/${botId}/connector-triggers`, body),
  updateConnectorTrigger: (id: string, body: UpdateConnectorTriggerRequest) => patch<ConnectorTriggerResponse>(`/connector-triggers/${id}`, body),
  deleteConnectorTrigger: (id: string) => del<OkResponse>(`/connector-triggers/${id}`),
  pauseConnectorTrigger: (id: string) => post<ConnectorTriggerResponse>(`/connector-triggers/${id}/pause`),
  resumeConnectorTrigger: (id: string) => post<ConnectorTriggerResponse>(`/connector-triggers/${id}/resume`),
  pollConnectorTrigger: (id: string) => post<ConnectorTriggerPollResponse>(`/connector-triggers/${id}/run`),
  connectorTriggerEvents: (id: string) => get<ConnectorTriggerEventsResponse>(`/connector-triggers/${id}/events${qs({ limit: 30 })}`),
  connectorTriggerPolls: (id: string) => get<ConnectorTriggerPollsResponse>(`/connector-triggers/${id}/polls${qs({ limit: 30 })}`),

  // scan and suggestions (P-01–P-07)
  scan: (botId: string) => get<ScanSettingsResponse>(`/bots/${botId}/scan`),
  updateScan: (botId: string, body: UpdateScanSettingsRequest) => patch<ScanSettingsResponse>(`/bots/${botId}/scan`, body),
  runScan: (botId: string) => post<StartScanResponse>(`/bots/${botId}/scan/run`),
  scans: (botId: string) => get<ScanRunsResponse>(`/bots/${botId}/scans${qs({ limit: 20 })}`),
  botSuggestions: (botId: string, params: { status?: SuggestionStatus; featured?: "true" | "false"; before?: string; limit?: number }) =>
    get<SuggestionsResponse>(`/bots/${botId}/suggestions${qs(params)}`),
  suggestion: (id: string) => get<SuggestionResponse>(`/suggestions/${id}`),
  acceptSuggestion: (id: string, body: AcceptSuggestionRequest) => post<SuggestionResponse>(`/suggestions/${id}/accept`, body),
  dismissSuggestion: (id: string, body: DismissSuggestionRequest) =>
    post<DismissSuggestionResponse>(`/suggestions/${id}/dismiss`, body),
  snoozeSuggestion: (id: string, until?: string) =>
    post<SuggestionResponse>(`/suggestions/${id}/snooze`, until ? { until } : {}),
  suggestionRoutine: (id: string) => post<SuggestionRoutineResponse>(`/suggestions/${id}/routine`),
  suggestionRules: (botId: string) => get<SuggestionRulesResponse>(`/bots/${botId}/suggestion-rules`),
  createSuggestionRule: (botId: string, text: string) => post<SuggestionRuleResponse>(`/bots/${botId}/suggestion-rules`, { text }),
  updateSuggestionRule: (id: string, text: string) => patch<SuggestionRuleResponse>(`/suggestion-rules/${id}`, { text }),
  deleteSuggestionRule: (id: string) => del<OkResponse>(`/suggestion-rules/${id}`),

  // notifications and the morning brief (N-01, N-02, P-08, P-10)
  notifications: (before?: string) => get<NotificationsResponse>(`/notifications${qs({ before, limit: 30 })}`),
  unreadCount: () => get<UnreadCountResponse>("/notifications/unread-count"),
  markNotificationsRead: (ids?: string[]) => post<UnreadCountResponse>("/notifications/read", ids ? { ids } : {}),
  notificationSettings: () => get<NotificationSettingsResponse>("/notifications/settings"),
  updateNotificationSettings: (body: UpdateNotificationSettingsRequest) =>
    patch<NotificationSettingsResponse>("/notifications/settings", body),
  botNotificationSettings: (botId: string, body: BotNotificationSettingsRequest) =>
    put<NotificationSettingsResponse>(`/notifications/settings/bots/${botId}`, body),
  briefs: () => get<BriefsResponse>(`/briefs${qs({ limit: 20 })}`),
  runBrief: () => post<BriefResponse>("/briefs/run"),

  // browser and vault (milestone 5)
  browser: () => get<BrowserStatusResponse>("/browser"),
  browserLogins: () => get<BrowserLoginsResponse>("/browser/logins"),
  browserLogin: (id: string) => get<BrowserLoginResponse>(`/browser/logins/${id}`),
  browserLoginDone: (id: string) => post<BrowserLoginResponse>(`/browser/logins/${id}/done`),
  browserLoginCancel: (id: string) => post<BrowserLoginResponse>(`/browser/logins/${id}/cancel`),
  siteRules: (botId: string) => get<BrowserSiteRulesResponse>(`/bots/${botId}/browser/site-rules`),
  deleteSiteRule: (botId: string, ruleId: string) => del<null>(`/bots/${botId}/browser/site-rules/${ruleId}`),
  vault: () => get<VaultResponse>("/vault"),
  createVaultLogin: (body: CreateVaultLoginRequest) => post<VaultLoginResponse>("/vault/logins", body),
  updateVaultLogin: (id: string, body: UpdateVaultLoginRequest) => patch<VaultLoginResponse>(`/vault/logins/${id}`, body),
  deleteVaultLogin: (id: string) => del<null>(`/vault/logins/${id}`),
  setVaultAccess: (id: string, access: VaultAccess[]) => put<VaultLoginResponse>(`/vault/logins/${id}/access`, { access }),
  vaultUsage: (loginId: string) => get<VaultUsageResponse>(`/vault/usage${qs({ loginId })}`),

  // Slack (milestone 6 step B): a bot's Slack app, its conversations, colleagues' requests, member ids
  slack: (botId: string) => get<SlackConnectionResponse>(`/bots/${botId}/slack`),
  connectSlack: (botId: string, body: ConnectSlackRequest) => put<SlackConnectionResponse>(`/bots/${botId}/slack`, body),
  setSlackEnabled: (botId: string, enabled: boolean) => patch<SlackConnectionResponse>(`/bots/${botId}/slack`, { enabled }),
  removeSlack: (botId: string) => del<null>(`/bots/${botId}/slack`),
  /** "Anslut": whether it works here, and the bot's Slack app made by the hub. */
  slackInstall: (botId: string) => get<SlackInstallStatusResponse>(`/bots/${botId}/slack/install`),
  startSlackInstall: (botId: string) => post<SlackInstallResponse>(`/bots/${botId}/slack/install`),
  slackExternalBots: (botId: string) => get<SlackExternalBotsResponse>(`/bots/${botId}/slack/external-bots`),
  slackWorkspaceBots: (botId: string) => get<SlackWorkspaceBotsResponse>(`/bots/${botId}/slack/workspace-bots`),
  allowSlackExternalBot: (botId: string, slackUserId: string) =>
    post<SlackExternalBotResponse>(`/bots/${botId}/slack/external-bots`, { slackUserId }),
  removeSlackExternalBot: (botId: string, entryId: string) => del<null>(`/bots/${botId}/slack/external-bots/${entryId}`),
  slackThreads: (botId: string, before?: string) => get<SlackThreadsResponse>(`/bots/${botId}/slack/threads${qs({ limit: 30, before })}`),
  slackThread: (id: string) => get<SlackThreadDetailResponse>(`/slack/threads/${id}`),
  readSlackThread: (id: string) => post<SlackThreadResponse>(`/slack/threads/${id}/read`),
  decideSlackRequest: (id: string, decision: "allow" | "deny") => post<SlackRequestResponse>(`/slack/requests/${id}/decision`, { decision }),
  mySlack: () => get<SlackIdentityResponse>("/me/slack"),
  slackUnread: () => get<SlackUnreadResponse>("/me/slack/unread"),
  setMySlack: (slackMemberId: string | null) => put<SlackIdentityResponse>("/me/slack", { slackMemberId }),

  // memory
  memory: (params: { botId?: string; scope?: MemoryScope; state?: MemoryState }) => get<MemoryResponse>(`/memory${qs(params)}`),
  createMemory: (body: CreateMemoryRequest) => post<MemoryNoteResponse>("/memory", body),
  updateMemory: (id: string, body: UpdateMemoryRequest) => patch<MemoryNoteResponse>(`/memory/${id}`, body),
  deleteMemory: (id: string) => del<OkResponse>(`/memory/${id}`),
  importMemory: (text: string) => post<ImportMemoryResponse>("/memory/import", { text }),

  // substitutes (M8 step A, G-04): for everyone
  substitutes: () => get<SubstitutesResponse>("/substitutes"),
  setSubstitute: (body: SetSubstituteRequest) => put<SubstituteResponse>("/substitutes", body),
  deleteSubstitute: (id: string) => del<OkResponse>(`/substitutes/${id}`),
  substituteApprovals: (status: "pending" | "decided") => get<SubstituteApprovalsResponse>(`/substitutes/approvals${qs({ status })}`),

  // admin
  admin: {
    // Bots (M8 step A, U-07/U-08): every bot's public facts, and moving or archiving a person's bots.
    bots: (filters: AdminBotFilters, cursor?: string, limit = 50) =>
      get<AdminBotsResponse>(
        `/admin/bots${qs({
          q: filters.q,
          ownerId: filters.ownerId,
          status: filters.status,
          archived: filters.archived === undefined ? undefined : String(filters.archived),
          paused: filters.paused === undefined ? undefined : String(filters.paused),
          ownerActive: filters.ownerActive === undefined ? undefined : String(filters.ownerActive),
          cursor,
          limit,
        })}`,
      ),
    botAction: (id: string, action: "pause" | "resume" | "archive" | "unarchive", body: AdminBotActionRequest = {}) =>
      post<AdminBotResponse>(`/admin/bots/${id}/${action}`, body),
    userBots: (userId: string) => get<AdminUserBotsResponse>(`/admin/users/${userId}/bots`),
    transferBots: (userId: string, body: TransferBotsRequest) => post<TransferBotsResponse>(`/admin/users/${userId}/bots/transfer`, body),
    userBotsAction: (userId: string, action: "archive" | "unarchive", body: AdminBotsActionRequest) =>
      post<AdminUserBotsResponse>(`/admin/users/${userId}/bots/${action}`, body),
    users: () => get<AdminUsersResponse>("/admin/users"),
    createUser: (body: CreateUserRequest) => post<AdminUserResponse>("/admin/users", body),
    updateUser: (id: string, body: UpdateUserRequest) => patch<AdminUserResponse>(`/admin/users/${id}`, body),
    /**
     * Personer → Händelser (M7 step B: the hub filters). `types`: only these; without, the whole account
     * group (sign-ins and sign-outs too).
     */
    accountEvents: (types: readonly string[] | null, cursor?: string) =>
      get<ActivityResponse>(`/admin/events${qs({ ...(types ? { types: types.join(",") } : { group: "account" }), cursor, limit: 50 })}`),
    settings: () => get<SettingsResponse>("/admin/settings"),
    updateSettings: (body: UpdateSettingsRequest) => patch<SettingsResponse>("/admin/settings", body),
    emergencyStop: (active: boolean) => post<SettingsResponse>("/admin/emergency-stop", { active }),
    providers: () => get<ProvidersResponse>("/admin/providers"),
    createProvider: (body: CreateProviderRequest) => post<ProviderResponse>("/admin/providers", body),
    updateProvider: (id: string, body: UpdateProviderRequest) =>
      patch<ProviderResponse>(`/admin/providers/${id}`, body),
    deleteProvider: (id: string) => del<OkResponse>(`/admin/providers/${id}`),
    syncModels: (id: string, family?: "claude") => post<SyncModelsResponse>(`/admin/providers/${id}/sync-models${qs({ family })}`),
    models: () => get<ModelsResponse>("/admin/models"),
    modelCooldowns: () => get<{ cooldowns: { modelId: string; until: string }[]; quota?: ModelQuota;
      plan?: ModelQuotaPlan; search?: { until: string; checking: boolean } }>("/admin/model-cooldowns"),
    quotaRouting: () => get<{ enabledBotIds: string[] }>("/admin/quota-routing"),
    setQuotaRouting: (id: string, enabled: boolean) => patch<OkResponse>(`/admin/quota-routing/${id}`, { enabled }),
    usage: (days: UsageDays) => get<{ days: number; since: string; bots: AdminBotUsage[] }>(`/admin/usage?days=${days}`),
    updateModel: (id: string, body: UpdateModelRequest) => patch<ModelResponse>(`/admin/models/${id}`, body),
    connectors: () => get<AdminConnectorsResponse>("/admin/connectors"),
    authHint: (url: string) => post<{ hint: "oauth" | "key" | "unknown" }>("/admin/connectors/auth-hint", { url }),
    createConnector: (body: CreateConnectorRequest) => post<CreateConnectorResponse>("/admin/connectors", body),
    connectorUsage: (id: string) => get<ConnectorUsageResponse>(`/admin/connectors/${id}/usage`),
    updateConnector: (id: string, body: UpdateConnectorRequest) =>
      patch<AdminConnectorResponse>(`/admin/connectors/${id}`, body),
    deleteConnector: (id: string) => del<OkResponse>(`/admin/connectors/${id}`),
    /** One more account slot of the same app, under its own name. */
    duplicateConnector: (id: string, name: string) => post<AdminConnectorResponse>(`/admin/connectors/${id}/duplicate`, { name }),
    syncConnector: (id: string) => post<SyncConnectorResponse>(`/admin/connectors/${id}/sync`),
    connectorTools: (id: string) => get<ConnectorToolsResponse>(`/admin/connectors/${id}/tools`),
    /** "Godta appens märkning": every unreviewed tool reviewed as the server labels it. */
    acceptConnectorTools: (id: string) => post<AcceptConnectorToolsResponse>(`/admin/connectors/${id}/tools/accept`),
    triggerSources: (connectorId: string) => get<TriggerSourcesResponse>(`/admin/connectors/${connectorId}/trigger-sources`),
    putTriggerSource: (connectorId: string, kind: ConnectorTriggerKind, body: PutTriggerSourceRequest) =>
      put<TriggerSourceResponse>(`/admin/connectors/${connectorId}/trigger-sources/${kind}`, body),
    deleteTriggerSource: (connectorId: string, kind: ConnectorTriggerKind) => del<OkResponse>(`/admin/connectors/${connectorId}/trigger-sources/${kind}`),
    testTriggerSource: (connectorId: string, kind: ConnectorTriggerKind, body: TestTriggerSourceRequest) =>
      post<TestTriggerSourceResponse>(`/admin/connectors/${connectorId}/trigger-sources/${kind}/test`, body),
    blockedDomains: () => get<BlockedDomainsResponse>("/admin/browser/blocked-domains"),
    blockDomain: (domain: string) => post<BlockedDomainResponse>("/admin/browser/blocked-domains", { domain }),
    unblockDomain: (id: string) => del<null>(`/admin/browser/blocked-domains/${id}`),
    setUserSlack: (userId: string, slackMemberId: string | null) => put<SlackIdentityResponse>(`/admin/users/${userId}/slack`, { slackMemberId }),
    slackWorkspace: () => get<SlackWorkspaceResponse>("/admin/slack/workspace"),
    saveSlackWorkspace: (body: SaveSlackWorkspaceRequest) => put<SlackWorkspaceResponse>("/admin/slack/workspace", body),
    removeSlackWorkspace: () => del<null>("/admin/slack/workspace"),
    toolWishes: () => get<ToolWishesResponse>("/admin/tool-wishes"),
    toolWishDone: (id: string) => post<ToolWishResponse>(`/admin/tool-wishes/${id}/done`),
    reviewTool: (connectorId: string, toolId: string, body: ReviewConnectorToolRequest) =>
      patch<ConnectorToolResponse>(`/admin/connectors/${connectorId}/tools/${toolId}`, body),
  },
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return "Något gick fel. Försök igen.";
}

/** A workspace file's address (always the requester's own workspace): inline for the viewer, else a download. */
export function workspaceFileUrl(path: string, inline = false): string {
  return `${BASE}/workspace/file${qs({ path, inline: inline ? "1" : undefined })}`;
}

/**
 * Uploads a file to the workspace as raw bytes (PUT /workspace/file), with progress (0–1). The hub
 * answers 413 file_too_large / workspace_full in Swedish; those become an ApiError like any call.
 */
/**
 * The hub's upload limit (WORKSPACE_UPLOAD_MAX_BYTES, default 10 MB). The hub does not publish it,
 * and it closes the connection as soon as it sees a larger body, which reaches the browser through
 * the /api proxy as a broken request; so a larger file is refused here with the hub's own words.
 */
export const UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

export function uploadWorkspaceFile(path: string, file: Blob, onProgress?: (share: number) => void, signal?: AbortSignal): Promise<WorkspaceFileResponse> {
  if (file.size > UPLOAD_MAX_BYTES) {
    return Promise.reject(new ApiError(413, "file_too_large", `Filen är för stor. Största tillåtna storlek är ${UPLOAD_MAX_BYTES / 1024 / 1024} MB.`));
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `${BASE}/workspace/file${qs({ path })}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "Kunde inte nå Hubben. Kontrollera nätverket och att Hubben är igång."));
    xhr.onabort = () => reject(new ApiError(0, "aborted", "Uppladdningen avbröts."));
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as WorkspaceFileResponse);
      if (isErrorBody(data)) return reject(new ApiError(xhr.status, data.error.code, data.error.message));
      if (xhr.status === 413) return reject(new ApiError(413, "file_too_large", "Filen är för stor."));
      reject(new ApiError(xhr.status, "unknown", `Något gick fel (HTTP ${xhr.status}).`));
    };
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });
}
