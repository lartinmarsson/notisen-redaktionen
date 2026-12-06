import { and, eq, inArray, ne } from "drizzle-orm";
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
        // Shared credentials (none / shared_secret) never need a person to sign in; old rows are ignored.
        inArray(connectors.authMode, ["user_secret", "oauth"]),
      ),
    );
  return rows.map((r) => r.id);
}
