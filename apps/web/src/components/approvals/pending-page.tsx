"use client";

import { Inbox } from "lucide-react";
import Link from "next/link";
import { errorMessage } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { useBots, usePendingApprovals } from "@/lib/queries";
import { ApprovalCard } from "../chat/approval-card";
import { MenuButton } from "../shell/mobile-top-bar";
import { BotAvatar } from "../ui/avatar";
import { Spinner } from "../ui/spinner";

/** Every open approval across your bots, newest first. */
export function PendingPage() {
  const pending = usePendingApprovals();
  const bots = useBots();
  const list = pending.data ?? [];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-2 sm:px-4">
        <MenuButton />
        <Inbox className="hidden size-4 text-text-2 sm:block" aria-hidden />
        <h1 className="text-[15px] font-semibold">Väntar på dig</h1>
        <span className="tabular text-[13px] text-text-3">{list.length}</span>
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-3 py-5 sm:px-6" data-testid="pending-list">
          {pending.isPending ? (
            <div className="flex justify-center py-8 text-text-3">
              <Spinner className="size-5" label="Laddar" />
            </div>
          ) : pending.error ? (
            <p role="alert" className="text-sm text-danger">{errorMessage(pending.error)}</p>
          ) : list.length === 0 ? (
            <div className="py-16 text-center">
              <p className="text-[15px] font-medium">Inget väntar på dig.</p>
              <p className="mt-1 text-[13px] text-text-3">När en bot behöver ditt godkännande hamnar det här.</p>
            </div>
          ) : (
            list.map((a) => {
              const bot = bots.data?.find((b) => b.id === a.botId);
              return (
                <ApprovalCard
                  key={a.id}
                  approval={a}
                  context={
                    bot && (
                      <Link
                        href={`/bot/${bot.id}`}
                        className="flex items-center gap-2 border-b border-line px-4 py-2 text-[13px] hover:bg-surface-2"
                      >
                        <BotAvatar avatar={bot.avatar} size={20} />
                        <span className="font-medium">{bot.name}</span>
                        <span className="text-text-3">· {formatWhen(a.createdAt)}</span>
                        <span className="ml-auto text-accent-text">Öppna chatten</span>
                      </Link>
                    )
                  }
                />
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
