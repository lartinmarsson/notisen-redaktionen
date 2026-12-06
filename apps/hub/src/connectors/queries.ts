import { and, eq, ne } from "drizzle-orm";
import type { DbOrTx } from "../db/client.js";
import { botConnectors, connectorConnections, connectors } from "../db/schema.js";

/** Connectors the bot may use whose owner connection needs signing in again. */
export async function connectorsNeedingAuth(db: DbOrTx, botId: string, ownerId: string): Promise<string[]> {
  const rows = await db
    .select({ id: connectors.id })
    .from(botConnectors)
    .innerJoin(connectors, eq(connectors.id, botConnectors.connectorId))
    .innerJoin(
      connectorConnections,
      and(eq(connectorConnections.connectorId, connectors.id), eq(connectorConnections.userId, ownerId)),
    )
    .where(
      and(
        eq(botConnectors.botId, botId),
        ne(botConnectors.access, "off"),
        eq(connectors.enabled, true),
        eq(connectorConnections.status, "needs_auth"),
      ),
    );
  return rows.map((r) => r.id);
}
