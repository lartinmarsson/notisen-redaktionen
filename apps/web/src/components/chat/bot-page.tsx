"use client";

import { useParams } from "next/navigation";
import { useBots } from "@/lib/queries";
import { Spinner } from "../ui/spinner";
import { ChatView } from "./chat-view";
import { PublicBotView } from "./public-bot-view";

export function BotPage() {
  const { id } = useParams<{ id: string }>();
  const bots = useBots();
  const own = bots.data?.find((b) => b.id === id);
  if (own) return <ChatView key={own.id} bot={own} />;
  if (bots.isPending) {
    return (
      <div className="flex flex-1 items-center justify-center text-text-3">
        <Spinner className="size-5" label="Laddar" />
      </div>
    );
  }
  return <PublicBotView key={id} botId={id} />;
}
