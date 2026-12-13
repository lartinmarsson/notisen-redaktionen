import type { BoardService } from "./collab/board.js";
import type { GroupService } from "./collab/groups.js";
import type { ExchangeService } from "./collab/exchanges.js";
import type { Config } from "./config.js";
import type { ConnectorService } from "./connectors/service.js";
import type { Db } from "./db/client.js";
import type { EmailTransport } from "./email/transport.js";
import type { AgentEngine } from "./engine/types.js";
import type { ToolGateway } from "./gateway/gateway.js";
import type { ToolRegistry } from "./gateway/registry.js";
import type { ProviderRegistry } from "./providers/registry.js";
import type { RealtimeHub } from "./realtime/hub.js";
import type { Clock } from "./lib/clock.js";
import type { RoutineService } from "./automation/routines.js";
import type { WebhookService } from "./automation/webhooks.js";
import type { BoardTriggerService } from "./proactive/board-triggers.js";
import type { ConnectorTriggerService } from "./automation/connector-triggers.js";
import type { BriefService } from "./proactive/brief.js";
import type { NotificationService } from "./proactive/notifications.js";
import type { ProactiveScheduler } from "./proactive/scheduler.js";
import type { ScanService } from "./proactive/scan.js";
import type { SuggestionService } from "./proactive/suggestions.js";
import type { BrowserLoginService } from "./browser/logins.js";
import type { BrowserProfileService } from "./browser/profile.js";
import type { RetentionService } from "./services/retention.js";
import type { AutoMemoryService } from "./services/auto-memory.js";
import type { BrowserService } from "./browser/service.js";
import type { VaultService } from "./browser/vault.js";
import type { SkillService } from "./skills/service.js";
import type { ImprovementService } from "./improvement/proposals.js";
import type { ReflectionService } from "./improvement/reflection.js";
import type { SlackService } from "./slack/service.js";
import type { SubstituteService } from "./team/substitutes.js";
import type { TransferService } from "./team/transfer.js";
import type { PushService } from "./push/service.js";

/** Everything a request handler, the engine or a tool may use. Built once per app. */
export interface AppContext {
  config: Config;
  db: Db;
  realtime: RealtimeHub;
  providers: ProviderRegistry;
  tools: ToolRegistry;
  gateway: ToolGateway;
  engine: AgentEngine;
  email: EmailTransport;
  connectors: ConnectorService;
  exchanges: ExchangeService;
  board: BoardService;
  groups: GroupService;
  routines: RoutineService;
  webhooks: WebhookService;
  /** Milestone 4 step B: scans, suggestions, notifications, the morning brief, board triggers. */
  scans: ScanService;
  suggestions: SuggestionService;
  notifications: NotificationService;
  briefs: BriefService;
  boardTriggers: BoardTriggerService;
  /** M7 step C: connector triggers, new mail and new files (R-08). */
  connectorTriggers: ConnectorTriggerService;
  proactive: ProactiveScheduler;
  /** Milestone 5 step A: the browser, "Logga in åt mig" and the vault. */
  browser: BrowserService;
  browserLogins: BrowserLoginService;
  /** M8 step C (G-08): the browser profile's logged-in sites (stored marks), logout and reset. */
  browserProfile: BrowserProfileService;
  /** G-09 (milestone 9 step C): the daily pruning of the log tables. */
  retention: RetentionService;
  /** M1: memory that saves itself (background extraction after a person's runs). */
  autoMemory: AutoMemoryService;
  vault: VaultService;
  /** Milestone 5 step B: skills (R-09, R-10). */
  skills: SkillService;
  /** Milestone 6 step A: the weekly reflection (L-04) and improvement proposals (L-05, L-06, L-08). */
  reflections: ReflectionService;
  improvements: ImprovementService;
  /** Milestone 6 step B: the Slack bridge (X-01–X-09). */
  slack: SlackService;
  /** Milestone 8 step A: substitutes for approval cards (G-04) and moving bots between people (U-08). */
  substitutes: SubstituteService;
  transfers: TransferService;
  /** N-01: web push to the person's devices (a channel of `notifications`). */
  push: PushService;
  /** Scheduler and webhook time (tests control it). */
  clock: Clock;
}
