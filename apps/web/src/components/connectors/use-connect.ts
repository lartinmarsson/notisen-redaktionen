"use client";

import type { Connector } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { qk, upsertConnector } from "@/lib/queries";

/**
 * Connecting and disconnecting your own account. OAuth sends the browser to the provider's
 * sign-in page; the hub brings it back to the app with `?connector=…&connection=…`
 * (handled on the Koppla appar page). Other modes connect at once.
 */
export function useConnectActions(connector: Connector) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const after = useCallback(() => {
    void qc.invalidateQueries({ queryKey: qk.connectors });
    void qc.invalidateQueries({ queryKey: ["tools"] });
    void qc.invalidateQueries({ queryKey: qk.bots });
  }, [qc]);

  /** Resolves true when connected here (not for OAuth, which leaves the page). */
  const connect = useCallback(
    async (secret?: string): Promise<boolean> => {
      setBusy("connect");
      setError(null);
      try {
        const res = await api.connect(connector.id, secret ? { secret } : {});
        if (res.authorizationUrl) {
          window.location.assign(res.authorizationUrl);
          return false;
        }
        upsertConnector(qc, res.connector);
        after();
        setBusy(null);
        return true;
      } catch (err) {
        setError(errorMessage(err));
        setBusy(null);
        return false;
      }
    },
    [connector.id, qc, after],
  );

  const disconnect = useCallback(async (): Promise<boolean> => {
    setBusy("disconnect");
    setError(null);
    try {
      const res = await api.disconnect(connector.id);
      upsertConnector(qc, res.connector);
      after();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(null);
    }
  }, [connector.id, qc, after]);

  return { connect, disconnect, busy, error, setError };
}
