import type { ToolCallErrorCode } from "@redaktionen/shared";
import type * as s from "../db/schema.js";

export type ConnectorRow = typeof s.connectors.$inferSelect;
export type ConnectorToolRow = typeof s.connectorTools.$inferSelect;
export type ConnectionRow = typeof s.connectorConnections.$inferSelect;

/** The person must sign in again (or enter a new key) before the connector can be used. */
export class NeedsAuthError extends Error {
  constructor(
    readonly connectorId: string,
    readonly userId: string,
    message: string,
  ) {
    super(message);
    this.name = "NeedsAuthError";
  }
}

/** The connector cannot be used right now (not connected, disabled, unreachable …). */
export class ConnectorUnavailableError extends Error {
  constructor(
    message: string,
    readonly code: ToolCallErrorCode = "connector_unreachable",
  ) {
    super(message);
    this.name = "ConnectorUnavailableError";
  }
}
