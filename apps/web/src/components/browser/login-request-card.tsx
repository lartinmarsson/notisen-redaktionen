"use client";

import type { BrowserLoginRequest } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Globe, KeyRound, MonitorPlay, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { upsertBrowserLogin } from "@/lib/browser-queries";
import { formatAhead, formatWhen } from "@/lib/format";
import { BROWSER_LOGIN_STATUS_LABELS } from "@/lib/labels";
import { qk, refresh } from "@/lib/queries";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";

/** Where the live view opens for a login request (taken over, on the login page). */
export function liveViewHref(loginId: string): string {
  return `/webblasare?inloggning=${encodeURIComponent(loginId)}`;
}

function outcomeText(login: BrowserLoginRequest, botName: string): string | null {
  const when = login.resolvedAt ? ` ${formatWhen(login.resolvedAt)}` : "";
  switch (login.status) {
    case "pending":
      return null;
    case "done":
      return `Du loggade in${when}. ${botName} fortsätter.`;
    case "cancelled":
      return `Avbröts${when}. ${botName} fick veta att du inte loggade in.`;
    case "expired":
      return `Gick ut${when} utan att någon loggade in. ${botName} fick veta det.`;
  }
}

/** Klar / Avbryt for a login request; a request that closed meanwhile shows the hub's answer. */
export function useDecideLogin(login: BrowserLoginRequest) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<"done" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const decide = async (what: "done" | "cancel") => {
    setBusy(what);
    setError(null);
    try {
      const res = what === "done" ? await api.browserLoginDone(login.id) : await api.browserLoginCancel(login.id);
      upsertBrowserLogin(qc, res.login);
    } catch (err) {
      setError(errorMessage(err));
      // 409: it closed meanwhile (expired, or decided in another tab): fetch how it ended.
      if (err instanceof ApiError && err.status === 409) {
        void refresh(qc, { queryKey: qk.browserLogins });
        void refresh(qc, { queryKey: qk.inbox });
      }
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, decide };
}

/**
 * "Logga in åt mig" (W-04): a bot waits for you to log in for it in the live view. The same card
 * in the bot's thread and in Väntar på dig.
 */
export function LoginRequestCard({
  login,
  botName,
  context,
  focused = false,
  inLiveView = false,
}: {
  login: BrowserLoginRequest;
  botName: string;
  context?: React.ReactNode;
  /** Beside the live view itself: no link to open it. */
  inLiveView?: boolean;
  /** Opened from a notification: scrolled into view and outlined. */
  focused?: boolean;
}) {
  const { busy, error, decide } = useDecideLogin(login);
  const pending = login.status === "pending";
  const outcome = outcomeText(login, botName);
  const ref = useRef<HTMLElement>(null);
  const titleId = `login-${login.id}-title`;

  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "center" });
  }, [focused]);

  return (
    <section
      ref={ref}
      aria-labelledby={titleId}
      data-testid="login-request-card"
      data-login-id={login.id}
      data-status={login.status}
      className={`overflow-hidden rounded-xl border bg-surface ${pending ? "border-attention-line shadow-pop" : "border-line"} ${
        focused ? "ring-2 ring-accent/40" : ""
      }`}
    >
      {context}
      <header className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 ${pending ? "bg-attention-soft" : "bg-surface-2"}`}>
        <KeyRound className={`size-4 shrink-0 ${pending ? "text-attention" : "text-text-3"}`} aria-hidden />
        <h3 id={titleId} className="min-w-0 flex-1 text-[13.5px] font-semibold">
          {botName} ber dig logga in
        </h3>
        <Badge tone={pending ? "attention" : login.status === "done" ? "ok" : "neutral"} className="h-6 px-2 text-[12.5px]">
          {login.status === "done" && <Check className="size-3" aria-hidden />}
          <span data-testid="login-status">{BROWSER_LOGIN_STATUS_LABELS[login.status]}</span>
        </Badge>
      </header>
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <div className="flex flex-col gap-1">
          <p className="flex items-center gap-1.5 text-[15px] leading-snug font-semibold" data-testid="login-site">
            <Globe className="size-4 shrink-0 text-text-3" aria-hidden />
            {login.domain || login.url}
          </p>
          <p className="truncate text-[13px] text-text-3" title={login.url}>
            {login.url}
          </p>
        </div>
        <div className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px]">
          <span className="text-text-3">{botName} skriver: </span>
          <span className="[overflow-wrap:anywhere]" data-testid="login-reason">
            {login.reason}
          </span>
        </div>
        {pending ? (
          <>
            <p className="text-[13px] text-text-2" data-testid="login-expires">
              Går ut {formatAhead(login.expiresAt)}. {inLiveView ? "Logga in här i webbläsaren" : "Logga in i webbläsaren"} och tryck Klar, så fortsätter {botName}.
            </p>
            <p className="text-[13px] font-medium text-text" data-testid="login-no-password-note">
              Skriv aldrig ett lösenord i chatten. Logga in i webbläsarens live-vy – det du skriver där sparas inte och visas aldrig för
              boten.
            </p>
            <ErrorText error={error} />
            <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap" data-testid="login-actions">
              {!inLiveView && (
                <Link
                  href={liveViewHref(login.id)}
                  className="inline-flex h-12 items-center justify-center gap-2 rounded-lg border border-transparent bg-accent px-3.5 text-sm font-medium text-on-accent hover:bg-accent-hover sm:h-9"
                  data-testid="login-open-browser"
                >
                  <MonitorPlay className="size-4" aria-hidden />
                  Öppna webbläsaren
                </Link>
              )}
              <div className="grid grid-cols-2 gap-2 sm:contents">
                <Button className="h-12 sm:h-9" disabled={busy !== null} onClick={() => void decide("done")} data-testid="login-done">
                  <Check className="size-4" aria-hidden />
                  Klar
                </Button>
                <Button className="h-12 sm:h-9" variant="ghost" disabled={busy !== null} onClick={() => void decide("cancel")} data-testid="login-cancel">
                  <X className="size-4" aria-hidden />
                  Avbryt
                </Button>
              </div>
            </div>
          </>
        ) : (
          <>
            <p className={`text-[13.5px] ${login.status === "done" ? "text-ok" : "text-text-2"}`} data-testid="login-outcome">
              {outcome}
            </p>
            <ErrorText error={error} />
          </>
        )}
      </div>
    </section>
  );
}
