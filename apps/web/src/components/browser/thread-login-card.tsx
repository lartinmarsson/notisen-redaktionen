"use client";

import type { BrowserLoginRequest } from "@redaktionen/shared";
import { useSearchParams } from "next/navigation";
import { useBots } from "@/lib/queries";
import { LoginRequestCard } from "./login-request-card";

/** The login card where it happened in the thread; `?inloggning=<id>` (a notification) focuses it. */
export function ThreadLoginCard({ login }: { login: BrowserLoginRequest }) {
  const bots = useBots();
  const params = useSearchParams();
  const name = bots.data?.find((b) => b.id === login.botId)?.name ?? "Boten";
  return <LoginRequestCard login={login} botName={name} focused={params.get("inloggning") === login.id} />;
}
