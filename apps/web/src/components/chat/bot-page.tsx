"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useBots } from "@/lib/queries";
import { forgetMovedAway, useMovedAway } from "@/lib/team-queries";
import { Spinner } from "../ui/spinner";
import { useToast } from "../ui/toast";
import { ChatView } from "./chat-view";
import { PublicBotView } from "./public-bot-view";

export function BotPage() {
  const { id } = useParams<{ id: string }>();
  const bots = useBots();
  const movedAway = useMovedAway();
  const router = useRouter();
  const toast = useToast();
  const own = bots.data?.find((b) => b.id === id);
  // M8 step A: an admin moved this bot (it was yours) to someone else while it was open.
  const moved = !own && movedAway.has(id);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (!moved) return;
    setLeaving(true);
    toast.info("Boten har flyttats till en annan person av en admin. Den finns inte längre bland dina bots.");
    forgetMovedAway(id);
    router.replace("/");
  }, [moved, id, router, toast]);

  if (own) return <ChatView key={own.id} bot={own} />;
  if (bots.isPending || moved || leaving) {
    return (
      <div className="flex flex-1 items-center justify-center text-text-3">
        <Spinner className="size-5" label="Laddar" />
      </div>
    );
  }
  return <PublicBotView key={id} botId={id} />;
}
