import { and, eq } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { decryptSecret, encryptSecret } from "../lib/crypto.js";
import type { Db, DbOrTx } from "./client.js";
import {
  connectorConnections,
  connectorOAuthStates,
  connectors,
  type ConnectorOAuthState,
  providers,
  pushVapid,
  routines,
  slackApps,
  slackConnections,
  slackWorkspace,
  vaultItems,
  webhooks,
} from "./schema.js";

/**
 * M7: SECRETS_KEY rotation. Every secret encrypted with lib/crypto (G-10) is decrypted with the old key and
 * encrypted with the new one, in ONE transaction: either all of them move to the new key or none do.
 * A value that already opens with the new key (a repeated run) is left as it is; one that opens with
 * neither key stops the rotation and nothing is changed.
 *
 * Keep this list in step with the schema: every `*_enc` / `*_encrypted` column and the dynamically
 * registered OAuth client secret inside connectors.oauth_state.
 */
const COLUMNS: { name: string; table: PgTable; keys: PgColumn[]; cols: Record<string, PgColumn> }[] = [
  { name: "providers", table: providers, keys: [providers.id], cols: { apiKeyEncrypted: providers.apiKeyEncrypted } },
  { name: "connectors", table: connectors, keys: [connectors.id], cols: { secretsEnc: connectors.secretsEnc } },
  {
    name: "connector_connections",
    table: connectorConnections,
    keys: [connectorConnections.connectorId, connectorConnections.userId],
    cols: {
      secretEnc: connectorConnections.secretEnc,
      accessTokenEnc: connectorConnections.accessTokenEnc,
      refreshTokenEnc: connectorConnections.refreshTokenEnc,
    },
  },
  {
    name: "connector_oauth_states",
    table: connectorOAuthStates,
    keys: [connectorOAuthStates.stateHash],
    cols: { codeVerifierEnc: connectorOAuthStates.codeVerifierEnc },
  },
  { name: "push_vapid", table: pushVapid, keys: [pushVapid.id], cols: { privateKeyEnc: pushVapid.privateKeyEnc } },
  { name: "webhooks", table: webhooks, keys: [webhooks.id], cols: { secretEnc: webhooks.secretEnc } },
  { name: "vault_items", table: vaultItems, keys: [vaultItems.id], cols: { passwordEncrypted: vaultItems.passwordEncrypted } },
  {
    name: "routines",
    table: routines,
    keys: [routines.id],
    cols: { slackWatchTokenEnc: routines.slackWatchTokenEnc },
  },
  {
    name: "slack_connections",
    table: slackConnections,
    keys: [slackConnections.id],
    cols: { appTokenEnc: slackConnections.appTokenEnc, botTokenEnc: slackConnections.botTokenEnc },
  },
  {
    name: "slack_workspace",
    table: slackWorkspace,
    keys: [slackWorkspace.id],
    cols: { configTokenEnc: slackWorkspace.configTokenEnc, refreshTokenEnc: slackWorkspace.refreshTokenEnc },
  },
  {
    name: "slack_apps",
    table: slackApps,
    keys: [slackApps.id],
    cols: { clientSecretEnc: slackApps.clientSecretEnc, appTokenEnc: slackApps.appTokenEnc },
  },
];

export class RotationError extends Error {}

function reencrypt(value: string, oldKey: Buffer, newKey: Buffer, where: string): string | null {
  let plain: string;
  try {
    plain = decryptSecret(value, oldKey);
  } catch {
    try {
      decryptSecret(value, newKey);
      return null; // already on the new key
    } catch {
      throw new RotationError(`${where} går inte att öppna med varken den gamla eller den nya nyckeln.`);
    }
  }
  return encryptSecret(plain, newKey);
}

export interface RotationResult {
  /** Secrets moved to the new key, per table. */
  rotated: Record<string, number>;
  /** Secrets that already used the new key. */
  alreadyNew: number;
}

export async function rotateSecrets(db: Db, oldKey: Buffer, newKey: Buffer): Promise<RotationResult> {
  if (oldKey.length !== 32 || newKey.length !== 32) throw new RotationError("Nycklarna måste vara 32 byte (openssl rand -base64 32).");
  if (oldKey.equals(newKey)) throw new RotationError("Den nya nyckeln är samma som den gamla.");
  return db.transaction(async (tx) => {
    const result: RotationResult = { rotated: {}, alreadyNew: 0 };
    for (const t of COLUMNS) {
      result.rotated[t.name] = 0;
      const keyFields = Object.fromEntries(t.keys.map((k, i) => [`__k${i}`, k]));
      const rows = (await tx
        .select({ ...keyFields, ...t.cols })
        .from(t.table)
        .for("update")) as Record<string, string | null>[];
      for (const row of rows) {
        const set: Record<string, string> = {};
        for (const col of Object.keys(t.cols)) {
          const v = row[col];
          if (!v) continue;
          const next = reencrypt(v, oldKey, newKey, `${t.name}.${col} (${t.keys.map((_, i) => row[`__k${i}`]).join(", ")})`);
          if (next === null) result.alreadyNew += 1;
          else set[col] = next;
        }
        if (Object.keys(set).length) {
          await tx
            .update(t.table)
            .set(set)
            .where(and(...t.keys.map((k, i) => eq(k, row[`__k${i}`]!))));
          result.rotated[t.name]! += Object.keys(set).length;
        }
      }
    }
    result.rotated.connector_oauth_clients = await rotateRegisteredClients(tx, oldKey, newKey, result);
    return result;
  });
}

async function rotateRegisteredClients(tx: DbOrTx, oldKey: Buffer, newKey: Buffer, result: RotationResult): Promise<number> {
  let n = 0;
  const rows = await tx.select({ id: connectors.id, oauthState: connectors.oauthState }).from(connectors).for("update");
  for (const row of rows) {
    const reg = row.oauthState?.registered;
    if (!reg?.clientSecretEnc) continue;
    const next = reencrypt(reg.clientSecretEnc, oldKey, newKey, `connectors.oauth_state.registered (${row.id})`);
    if (next === null) {
      result.alreadyNew += 1;
      continue;
    }
    const state: ConnectorOAuthState = { ...row.oauthState, registered: { ...reg, clientSecretEnc: next } };
    await tx.update(connectors).set({ oauthState: state }).where(eq(connectors.id, row.id));
    n += 1;
  }
  return n;
}
