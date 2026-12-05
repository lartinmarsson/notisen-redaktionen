"use client";

import { Lock } from "lucide-react";
import { ApiError, errorMessage } from "@/lib/api";
import { BOT_STATUS_LABELS } from "@/lib/labels";
import { usePublicBot } from "@/lib/queries";
import { MobileTopBar } from "../shell/mobile-top-bar";
import { BotAvatar } from "../ui/avatar";
import { Spinner } from "../ui/spinner";

/** A colleague's bot: only its public profile exists for you (U-04). */
export function PublicBotView({ botId }: { botId: string }) {
  const q = usePublicBot(botId, true);
  const pub = q.data && "publicBot" in q.data ? q.data.publicBot : null;

  if (q.isPending) {
    return (
      <div className="flex flex-1 items-center justify-center text-text-3">
        <Spinner className="size-5" label="Laddar" />
      </div>
    );
  }
  if (!pub) {
    const gone = q.error instanceof ApiError && q.error.status === 404;
    return (
      <>
        <MobileTopBar title="Redaktionen" />
        <div className="flex flex-1 items-center justify-center p-6 text-center">
          <p role="alert" className="text-sm text-text-2">
            {gone ? "Boten finns inte längre." : q.error ? errorMessage(q.error) : "Boten finns inte."}
          </p>
        </div>
      </>
    );
  }
  return (
    <>
      <MobileTopBar title={pub.name} />
      <div className="flex flex-1 items-start justify-center overflow-y-auto p-6 sm:items-center" data-testid="public-bot">
        <div className="w-full max-w-md rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center gap-3">
            <BotAvatar avatar={pub.avatar} size={48} />
            <div className="min-w-0">
              <h1 className="truncate text-lg font-semibold">{pub.name}</h1>
              <p className="text-[13px] text-text-2">{pub.ownerName}s bot</p>
            </div>
          </div>
          <dl className="mt-5 grid grid-cols-[96px_1fr] gap-y-2.5 text-[13.5px]">
            <dt className="text-text-3">Etikett</dt>
            <dd>{pub.label ?? "–"}</dd>
            <dt className="text-text-3">Område</dt>
            <dd className="whitespace-pre-wrap">{pub.area ?? "–"}</dd>
            <dt className="text-text-3">Status</dt>
            <dd>{BOT_STATUS_LABELS[pub.status]}</dd>
            <dt className="text-text-3">Ägare</dt>
            <dd>{pub.ownerName}</dd>
          </dl>
          <p className="mt-5 flex items-start gap-2 rounded-lg bg-surface-2 px-3 py-2.5 text-[12.5px] text-text-2">
            <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            Samtal, minne och instruktioner är privata för {pub.ownerName}. Du ser bara botens namn, etikett, område och
            status.
          </p>
        </div>
      </div>
    </>
  );
}
