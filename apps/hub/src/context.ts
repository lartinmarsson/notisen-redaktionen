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
}
