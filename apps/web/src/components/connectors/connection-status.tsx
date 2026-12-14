import type { ConnectionStatus } from "@redaktionen/shared";
import { Ban, Check, CircleAlert, Unplug } from "lucide-react";
import { CONNECTION_STATUS_LABELS } from "@/lib/labels";
import { Badge } from "../ui/badge";

const TONE = { connected: "ok", needs_auth: "attention", not_connected: "neutral", disabled: "neutral" } as const;

/** Your own connection to a connector, in plain Swedish. */
export function ConnectionStatusBadge({ status }: { status: ConnectionStatus }) {
  const Icon = status === "connected" ? Check : status === "needs_auth" ? CircleAlert : status === "disabled" ? Ban : Unplug;
  return (
    <Badge tone={TONE[status]} className="h-6 px-2 text-[12.5px]">
      <Icon className="size-3" aria-hidden />
      <span data-testid="connection-status" data-status={status}>
        {CONNECTION_STATUS_LABELS[status]}
      </span>
    </Badge>
  );
}
