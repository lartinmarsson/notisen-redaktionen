"use client";

import { useQuery } from "@tanstack/react-query";
import { api, errorMessage } from "@/lib/api";
import { qk } from "@/lib/queries";
import { Spinner } from "../ui/spinner";

const people = (n: number) => (n === 1 ? "1 person" : `${n} personer`);
const bots = (n: number) => (n === 1 ? "1 bot" : `${n} bots`);

/** Who is affected by deleting a connector or changing its address or sign-in: from GET /admin/connectors/:id/usage. */
export function ConnectorUsage({ connectorId, verb, shared = false }: { connectorId: string; verb: "delete" | "change"; shared?: boolean }) {
  const usage = useQuery({ queryKey: qk.admin.connectorUsage(connectorId), queryFn: () => api.admin.connectorUsage(connectorId) });
  if (usage.isPending) return <Spinner className="size-3.5 text-text-3" label="Räknar berörda" />;
  if (usage.error) return <span className="text-danger">{errorMessage(usage.error)}</span>;
  const { connectedUsers, bots: list } = usage.data;
  // none / shared_secret: connected for everyone, nobody has a connection of their own.
  if (shared) {
    return (
      <span data-testid="connector-usage">
        <strong className="font-semibold">Kopplingen är gemensam för alla och {list.length === 0 ? "ingen bot" : bots(list.length)} har åtkomst.</strong>
        {list.length > 0 && verb === "delete" && " Botarnas åtkomst tas bort."}
        {list.length > 0 && <span className="mt-1 block text-text-2">{list.map((b) => `${b.name} (${b.ownerName})`).join(", ")}</span>}
      </span>
    );
  }
  if (connectedUsers === 0 && list.length === 0) {
    return <span data-testid="connector-usage">Ingen har kopplat sitt konto och ingen bot har åtkomst.</span>;
  }
  const consequence =
    verb === "delete"
      ? "Deras kopplingar och botarnas åtkomst tas bort."
      : "Alla kopplas från och måste koppla sitt konto igen; botarnas åtkomst finns kvar.";
  return (
    <span data-testid="connector-usage">
      <strong className="font-semibold">
        {people(connectedUsers)} har kopplat sitt konto och {bots(list.length)} har åtkomst.
      </strong>{" "}
      {consequence}
      {list.length > 0 && (
        <span className="mt-1 block text-text-2">
          {list.map((b) => `${b.name} (${b.ownerName})`).join(", ")}
        </span>
      )}
    </span>
  );
}
