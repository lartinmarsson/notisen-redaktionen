"use client";

import { useQuery } from "@tanstack/react-query";
import { api, errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { qk, useBots } from "@/lib/queries";
import { Spinner } from "../ui/spinner";

/** AUTH_MODE=dev: mail "sent" by your bots lands here instead of in a real inbox. */
export function OutboxSection() {
  const outbox = useQuery({ queryKey: qk.outbox, queryFn: api.outbox, staleTime: 0 });
  const bots = useBots();
  const botName = (id: string | null) => bots.data?.find((b) => b.id === id)?.name ?? "Okänd bot";
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13.5px] text-text-2">
        I utvecklingsläget skickas ingen e-post på riktigt. Det dina bots har skickat hamnar här.
      </p>
      {outbox.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : outbox.error ? (
        <p role="alert" className="text-sm text-danger">{errorMessage(outbox.error)}</p>
      ) : outbox.data.emails.length === 0 ? (
        <p className="text-[13.5px] text-text-3">Utkorgen är tom.</p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="outbox">
          {outbox.data.emails.map((m) => (
            <li key={m.id} className="rounded-lg border border-line p-3" data-testid="outbox-mail">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-text-3">
                <span>
                  Från {botName(m.botId)} · {formatWhen(m.createdAt)}
                </span>
              </div>
              <p className="mt-1 text-[14px]">
                <span className="text-text-3">Till </span>
                <span className="font-medium" data-testid="outbox-to">{m.to}</span>
              </p>
              <p className="text-[14px] font-semibold">{m.subject}</p>
              <p className="mt-1 text-[13.5px] whitespace-pre-wrap text-text-2">{m.body}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
