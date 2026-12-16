import { watchCompetencies } from "@redaktionen/shared";
import type {
  ActivityEvent,
  AnyActivityEventType,
  Approval,
  Bot,
  BotPublic,
  MemoryNote,
  Message,
  Model,
  Provider,
  Run,
  ToolCall,
  User,
} from "@redaktionen/shared";
import type * as s from "../db/schema.js";
import { iso, isoOrNull } from "../lib/time.js";
import { vendorOf } from "../lib/vendor.js";

export type UserRow = typeof s.users.$inferSelect;
export type BotRow = typeof s.bots.$inferSelect;
export type MessageRow = typeof s.messages.$inferSelect;
export type RunRow = typeof s.runs.$inferSelect;
export type ToolCallRow = typeof s.toolCalls.$inferSelect;
export type ApprovalRow = typeof s.approvals.$inferSelect;
export type MemoryRow = typeof s.memoryNotes.$inferSelect;
export type ProviderRow = typeof s.providers.$inferSelect;
export type ModelRow = typeof s.models.$inferSelect;
export type EventRow = typeof s.events.$inferSelect;
export type ExchangeRow = typeof s.exchanges.$inferSelect;
export type AskEntryRow = typeof s.botAskEntries.$inferSelect;

export const toUser = (u: UserRow): User => ({ id: u.id, name: u.name, email: u.email, role: u.role });

export function toBot(b: BotRow, extra: { threadId: string; spentTodayUsd: number; unreadCount: number; connectorsNeedingAuth?: string[] }): Bot {
  const needingAuth = extra.connectorsNeedingAuth ?? [];
  return {
    id: b.id,
    ownerId: b.ownerId,
    name: b.name,
    label: b.label,
    area: b.area,
    instructions: b.instructions,
    avatar: b.avatar,
    modelId: b.modelId,
    lightModelId: b.lightModelId,
    heavyModelId: b.heavyModelId,
    lightFallbackModelId: b.lightFallbackModelId,
    standardFallbackModelId: b.standardFallbackModelId,
    heavyFallbackModelId: b.heavyFallbackModelId,
    useDefaultFallback: b.useDefaultFallback ?? true,
    smartMemory: b.smartMemory ?? false,
    lockedTier: b.lockedTier,
    lockedModelId: b.lockedModelId,
    selfCheck: b.selfCheck,
    status: b.status,
    errorMessage: b.errorMessage,
    // updated_at changes only when the status changes, so in "error" it is when the failure happened.
    errorAt: b.status === "error" ? b.updatedAt.toISOString() : null,
    attention: b.status === "waiting" || b.status === "error" || needingAuth.length > 0,
    connectorsNeedingAuth: needingAuth,
    paused: b.paused,
    archived: b.archived,
    pinned: b.pinned,
    sectionId: b.sectionId,
    hidden: b.hidden,
    isPrimary: b.isPrimary,
    scanEnabled: b.scanEnabled,
    ...(b.scanWatch ? { competencies: watchCompetencies(b.scanWatch) } : {}),
    browserEnabled: b.browserEnabled,
    freeBrowsing: b.freeBrowsing,
    autonomy: b.autonomy,
    autoMemory: b.autoMemory,
    toolLoading: b.toolLoading,
    notifications: b.notifications,
    dailyBudgetUsd: b.dailyBudgetUsd,
    spentTodayUsd: extra.spentTodayUsd,
    threadId: extra.threadId,
    unreadCount: extra.unreadCount,
    createdAt: iso(b.createdAt),
    updatedAt: iso(b.updatedAt),
  };
}

/** The only shape of a bot that colleagues ever get (U-04). */
export function toBotPublic(b: BotRow, ownerName: string): BotPublic {
  return {
    id: b.id,
    ownerId: b.ownerId,
    ownerName,
    name: b.name,
    label: b.label,
    area: b.area,
    avatar: b.avatar,
    status: b.status,
    archived: b.archived,
  };
}

export function toMessage(m: MessageRow, feedback: { rating: "up" | "down"; comment: string | null } | null = null): Message {
  return {
    id: m.id,
    threadId: m.threadId,
    senderType: m.senderType,
    senderUserId: m.senderUserId,
    senderBotId: m.senderBotId,
    text: m.text,
    replyToId: m.replyToId,
    runId: m.runId,
    status: m.status,
    steered: m.steered,
    superseded: m.superseded,
    important: m.important,
    systemKind: m.systemKind ?? null,
    kind: m.kind,
    exchangeId: m.exchangeId,
    boardPostId: m.boardPostId,
    routineId: m.routineId,
    ...(m.reportDecision ? { reportDecision: m.reportDecision } : {}),
    webhookId: m.webhookId,
    suggestionId: m.suggestionId,
    briefId: m.briefId,
    boardTriggerId: m.boardTriggerId,
    connectorTriggerId: m.connectorTriggerId ?? null,
    connectorTriggerEventId: m.connectorTriggerEventId ?? null,
    addressing: m.addressedReason ? { botIds: m.addressedBotIds ?? [], reason: m.addressedReason } : null,
    files: m.files ?? [],
    slack: m.slack ?? null,
    feedback,
    createdAt: iso(m.createdAt),
    updatedAt: iso(m.updatedAt),
  };
}

export function toRun(r: RunRow): Run {
  return {
    id: r.id,
    botId: r.botId,
    threadId: r.threadId,
    trigger: r.trigger,
    triggerMessageId: r.triggerMessageId,
    status: r.status,
    exchangeId: r.exchangeId,
    boardPostId: r.boardPostId,
    slackThreadId: r.slackThreadId,
    skillId: r.skillId,
    skillName: r.skillName,
    skillVersion: r.skillVersion,
    groupId: r.groupId,
    routineId: r.routineId,
    routineRunId: r.routineRunId,
    webhookId: r.webhookId,
    webhookEventId: r.webhookEventId,
    suggestionId: r.suggestionId,
    briefId: r.briefId,
    boardTriggerId: r.boardTriggerId,
    boardTriggerEventId: r.boardTriggerEventId,
    connectorTriggerId: r.connectorTriggerId ?? null,
    connectorTriggerEventId: r.connectorTriggerEventId ?? null,
    manual: r.manual,
    waitingForExchangeId: r.status === "waiting_approval" ? (r.state?.pending?.exchangeId ?? null) : null,
    statusLine: r.statusLine,
    error: r.error,
    modelId: r.modelId,
    modelName: r.modelName,
    tier: r.tier,
    tierReason: r.tierReason,
    tierNote: r.tierNote,
    fallbackFromModelName: r.fallbackFromModelName,
    toolLoading: r.toolLoading ?? null,
    timings: r.timings ?? null,
    selfCheck: r.checkStatus
      ? {
          status: r.checkStatus,
          note: r.checkNote,
          costUsd: r.checkCostUsd,
          escalatedTier: r.escalatedTier,
          escalatedModelName: r.escalatedModelName,
        }
      : null,
    answerTier: r.checkStatus === "corrected" ? (r.escalatedTier ?? r.tier) : r.tier,
    important: r.important,
    review: r.reviewStatus
      ? {
          status: r.reviewStatus,
          reviewerModelId: r.reviewModelId,
          reviewerModelName: r.reviewModelName,
          reviewerProviderName: r.reviewProviderName,
          answerProviderName: r.answerProviderName,
          independence: r.reviewIndependence ?? null,
          answerVendor: r.answerVendor ?? null,
          reviewerVendor: r.reviewerVendor ?? null,
          remarks: r.reviewRemarks ?? [],
          corrected: r.reviewCorrected,
          note: r.reviewNote,
          costUsd: r.reviewCostUsd,
        }
      : null,
    reflectionId: r.reflectionId,
    steps: r.steps,
    tokensIn: r.tokensIn,
    tokensOut: r.tokensOut,
    costUsd: r.costUsd,
    costEstimated: r.costEstimated,
    startedAt: isoOrNull(r.startedAt),
    endedAt: isoOrNull(r.endedAt),
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
  };
}

/** `withCode: false` leaves out run_code's structured result (a viewer who is not the bot's owner). */
export function toToolCall(t: ToolCallRow, withCode = true): ToolCall {
  return {
    id: t.id,
    runId: t.runId,
    botId: t.botId,
    tool: t.tool,
    toolClass: t.toolClass,
    categories: t.categories,
    arguments: t.arguments,
    outcome: t.outcome,
    error: t.error,
    errorCode: t.errorCode ?? null,
    durationMs: t.durationMs,
    approvalId: t.approvalId,
    connectorId: t.connectorId,
    connectorName: t.connectorName,
    exchangeId: t.exchangeId,
    code: withCode ? (t.codeResult ?? null) : null,
    search: t.searchResult ?? null,
    createdAt: iso(t.createdAt),
    finishedAt: isoOrNull(t.finishedAt),
  };
}

export function toApproval(a: ApprovalRow): Approval {
  return {
    id: a.id,
    botId: a.botId,
    runId: a.runId,
    threadId: a.threadId,
    tool: a.tool,
    title: a.toolTitle,
    categories: a.categories,
    summary: a.summary,
    exchangeId: a.exchangeId,
    groupId: a.groupId,
    connectorId: a.connectorId,
    connectorName: a.connectorName,
    connectorInternal: a.connectorInternal,
    reason: a.reason,
    arguments: a.arguments,
    editedArguments: a.editedArguments,
    choice: a.choice ?? null,
    browser: a.browser ?? null,
    status: a.status,
    resolutionNote: a.resolutionNote,
    closedByMessage: a.closedByMessage,
    slack: a.slack ?? null,
    decidedBy: a.decidedBy,
    decidedByName: a.decidedByName,
    decidedAsSubstitute: a.decidedAsSubstitute,
    decidedAt: isoOrNull(a.decidedAt),
    expiresAt: iso(a.expiresAt),
    createdAt: iso(a.createdAt),
  };
}

export function toMemoryNote(n: MemoryRow, source: { text: string; createdAt: Date } | null, orphaned = false): MemoryNote {
  return {
    id: n.id,
    scope: n.scope,
    orphaned,
    botId: n.botId,
    sectionId: n.sectionId,
    protected: n.protected ?? false,
    expiresAt: isoOrNull(n.expiresAt),
    archivedAt: isoOrNull(n.archivedAt),
    trashedAt: isoOrNull(n.trashedAt),
    reason: n.reason,
    replacedById: n.replacedById,
    createdByBotId: n.createdByBotId,
    text: n.text,
    sourceMessageId: n.sourceMessageId,
    sourceExcerpt: source ? source.text.slice(0, 200) : null,
    sourceAt: source ? iso(source.createdAt) : null,
    replacesId: n.replacesId,
    createdBy: n.createdBy,
    createdAt: iso(n.createdAt),
    updatedAt: iso(n.updatedAt),
  };
}

export function toProvider(p: ProviderRow): Provider {
  return {
    id: p.id,
    name: p.name,
    kind: p.kind,
    baseUrl: p.baseUrl,
    hasApiKey: p.apiKeyEncrypted !== null,
    enabled: p.enabled,
    createdAt: iso(p.createdAt),
    updatedAt: iso(p.updatedAt),
  };
}

export function toModel(m: ModelRow, providerName: string): Model {
  return {
    id: m.id,
    providerId: m.providerId,
    providerName,
    name: m.name,
    displayName: m.displayName,
    inputPricePerMTok: m.inputPricePerMTok,
    outputPricePerMTok: m.outputPricePerMTok,
    enabled: m.enabled,
    purpose: m.purpose,
    supportsImages: m.supportsImages,
    vendor: vendorOf(m),
    vendorGuessed: !m.vendorSet,
    promptCaching: m.promptCaching,
    cachedInputPricePerMTok: m.cachedInputPricePerMTok ?? null,
    reasoningEffort: m.reasoningEffort ?? null,
  };
}

export function toActivityEvent(e: EventRow): ActivityEvent {
  return {
    id: e.id,
    createdAt: iso(e.createdAt),
    actorType: e.actorType,
    actorId: e.actorId,
    type: e.type as AnyActivityEventType,
    objectType: e.objectType,
    objectId: e.objectId,
    botId: e.botId,
    ownerId: e.ownerId,
    payload: e.payload,
  };
}
