"use client";

import type { Bot } from "@redaktionen/shared";
import { useRef, useState } from "react";
import { Dialog } from "../ui/dialog";
import { Select } from "../ui/field";
import { NewRoutine } from "../proactive/routines-tab";
import { NewBoardTrigger, NewWebhook, SecretReveal } from "../proactive/triggers-tab";
import type { Webhook } from "@redaktionen/shared";

/** "Ny rutin": the same plain-text flow as in a bot, plus a choice of bot when there are several. */
export function NewRoutineDialog({ open, onOpenChange, bots, initialBotId }: { open: boolean; onOpenChange: (o: boolean) => void; bots: Bot[]; initialBotId?: string }) {
  const [botId, setBotId] = useState(initialBotId ?? bots.find((b) => b.isPrimary)?.id ?? bots[0]?.id ?? "");
  const bot = bots.find((b) => b.id === botId) ?? bots[0];
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Ny rutin" width="max-w-lg">
      <div className="flex flex-col gap-4" data-testid="new-routine-dialog">
        {bots.length > 1 && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="new-routine-bot" className="text-[13px] font-medium">
              Bot
            </label>
            <Select id="new-routine-bot" value={bot?.id ?? ""} onChange={(e) => setBotId(e.target.value)} data-testid="new-routine-bot">
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </div>
        )}
        {bot && <NewRoutine key={bot.id} bot={bot} onDone={() => onOpenChange(false)} />}
      </div>
    </Dialog>
  );
}

/** A new event start for a bot: a webhook (the secret is shown once, here) or a board watch. */
export function NewEventDialog({ kind, bot, onClose }: { kind: "webhook" | "board" | null; bot: Bot; onClose: () => void }) {
  const [created, setCreated] = useState<{ webhook: Webhook; secret: string } | null>(null);
  const createdRef = useRef(false);
  const close = () => {
    createdRef.current = false;
    setCreated(null);
    onClose();
  };
  return (
    <Dialog
      open={kind !== null}
      onOpenChange={(o) => !o && close()}
      title={kind === "webhook" ? "Ny webhook" : "Ny tavelbevakning"}
      width="max-w-lg"
    >
      {kind === "webhook" &&
        (created ? (
          <SecretReveal secret={created.secret} webhook={created.webhook} onClose={close} />
        ) : (
          <NewWebhook
            bot={bot}
            startOpen
            onCreated={(r) => {
              createdRef.current = true;
              setCreated({ webhook: r.webhook, secret: r.secret });
            }}
            onCancel={() => {
              if (!createdRef.current) close();
            }}
          />
        ))}
      {kind === "board" && <NewBoardTrigger bot={bot} startOpen onDone={close} />}
    </Dialog>
  );
}
