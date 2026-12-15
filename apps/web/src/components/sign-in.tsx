"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Info, MonitorDown } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { qk, useDevUsers, useMe } from "@/lib/queries";
import { safeReturnTo } from "@/lib/return-to";
import { Button } from "./ui/button";
import { ErrorText } from "./ui/field";
import { Spinner } from "./ui/spinner";
import { StringerMark } from "./ui/stringer-mark";

/**
 * /logga-in. Works signed out (the hub's refusal page links here). GET /auth/config says how:
 * "google" shows one button that sends the whole page to the hub's start address (never fetch:
 * the hub answers with a redirect to Google); "dev" keeps the person picker.
 */
export function SignIn() {
  const router = useRouter();
  const params = useSearchParams();
  const returnTo = safeReturnTo(params.get("returnTo"));
  const sessionEnded = params.get("orsak") === "session";
  const me = useMe();
  const config = useQuery({ queryKey: qk.authConfig, queryFn: api.authConfig, retry: false, staleTime: Infinity });

  useEffect(() => {
    if (me.data) router.replace(returnTo);
  }, [me.data, router, returnTo]);

  return (
    <main className="relative flex min-h-dvh items-center justify-center px-4 py-3">
      <div className="w-full max-w-[400px]" data-testid="sign-in">
        {sessionEnded && (
          <p
            role="status"
            className="mb-4 flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[13.5px] text-text-2"
            data-testid="session-ended"
          >
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
            Din session har avslutats. Logga in igen för att fortsätta.
          </p>
        )}
        {config.isPending || me.data ? (
          <div className="flex justify-center p-6 text-white/75">
            <Spinner label="Laddar" />
          </div>
        ) : config.error ? (
          <div className="rounded-xl border border-line bg-surface p-6">
            <Wordmark />
            <div className="mt-4">
              <ErrorText error={errorMessage(config.error)} />
            </div>
            <Button className="mt-4" onClick={() => void config.refetch()}>
              Försök igen
            </Button>
          </div>
        ) : config.data.authMode === "google" && config.data.loginUrl ? (
          <GoogleSignIn loginUrl={config.data.loginUrl} returnTo={returnTo} />
        ) : (
          <div className="rounded-2xl border border-line bg-surface px-6 py-7 shadow-pop">
            <DevSignIn returnTo={returnTo} />
            <DesktopLink returnTo={returnTo} />
          </div>
        )}
      </div>
    </main>
  );
}

function Wordmark() {
  return (
    <h1 className="inline-flex items-center gap-2.5 text-[26px] font-bold tracking-[-0.045em]">
      <StringerMark size={37} />
      Stringer
    </h1>
  );
}

function DesktopLink({ returnTo }: { returnTo: string }) {
  // Keep the pairing flow focused on the code the person already has.
  if (/^\/(koppla-app|desktop)(?:[/?#]|$)/.test(returnTo)) return null;
  const href = returnTo === "/" ? "/desktop" : "/desktop?" + new URLSearchParams({ returnTo });
  return (
    <Link href={href} prefetch={false}
      className="mt-2 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-medium text-text-2 transition-colors hover:bg-surface-2 hover:text-text">
      <MonitorDown className="size-[17px]" aria-hidden />
      Ladda ner till desktop
    </Link>
  );
}

function GoogleSignIn({ loginUrl, returnTo }: { loginUrl: string; returnTo: string }) {
  const [leaving, setLeaving] = useState(false);
  const href = `${loginUrl}?${new URLSearchParams({ returnTo }).toString()}`;
  return (
    <div className="rounded-[22px] border border-line bg-surface px-5 py-8 text-center shadow-[0_20px_65px_-12px_rgba(0,0,0,0.5)] sm:px-9 sm:py-9 dark:border-white/15" data-testid="google-sign-in">
      <Wordmark />
      <p className="mt-2 text-[14.5px] text-balance text-text-2">Logga in med ditt jobbkonto för att komma till dina bots.</p>
      {/* A plain link: the whole page goes to the hub, which sends it on to Google. */}
      <a
        href={href}
        onClick={() => setLeaving(true)}
        aria-disabled={leaving || undefined}
        className="mt-7 inline-flex min-h-12 w-full items-center justify-center gap-2.5 rounded-xl border border-line-strong bg-white px-2 text-[15px] font-semibold text-[#221f1c] shadow-sm transition-colors hover:bg-[#f4f3ef] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent aria-disabled:pointer-events-none aria-disabled:opacity-70"
        data-testid="google-sign-in-button"
      >
        {leaving ? <Spinner /> : <GoogleMark />}
        Logga in med Google
      </a>
      <DesktopLink returnTo={returnTo} />
      <p className="mt-3 text-xs leading-[1.55] text-balance text-text-3">Saknar du tillgång? Be en administratör lägga till din e-postadress.</p>
    </div>
  );
}

/** Google's "G", drawn inline (no external assets). */
function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-[18px]" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/** AUTH_MODE=dev: pick who you are. */
function DevSignIn({ returnTo }: { returnTo: string }) {
  const qc = useQueryClient();
  const router = useRouter();
  const users = useDevUsers();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const signIn = async (userId: string) => {
    setBusy(userId);
    setError(null);
    try {
      const res = await api.devLogin(userId);
      qc.clear();
      qc.setQueryData(qk.me, res);
      router.replace(returnTo);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
    }
  };

  return (
    <>
      <Wordmark />
      <p className="mt-1 text-sm text-text-2">Utvecklingsläge: välj vem du är.</p>
      <div className="mt-6 overflow-hidden rounded-xl border border-line bg-surface">
        {users.isPending ? (
          <div className="flex justify-center p-6 text-text-3">
            <Spinner label="Laddar användare" />
          </div>
        ) : users.error ? (
          <p role="alert" className="p-4 text-sm text-danger">
            {errorMessage(users.error)}
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {users.data.users.map((u) => (
              <li key={u.id}>
                <button
                  type="button"
                  onClick={() => void signIn(u.id)}
                  disabled={busy !== null}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2 disabled:opacity-60"
                  data-testid={`dev-user-${u.name}`}
                >
                  <span className="inline-flex size-9 items-center justify-center rounded-full bg-surface-3 text-sm font-semibold">
                    {u.name.slice(0, 1)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14.5px] font-medium">{u.name}</span>
                    <span className="block truncate text-xs text-text-3">
                      {u.email}
                      {u.role === "admin" ? " · admin" : ""}
                    </span>
                  </span>
                  {busy === u.id ? <Spinner /> : <ArrowRight className="size-4 text-text-3" aria-hidden />}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="mt-3">
        <ErrorText error={error} />
      </div>
    </>
  );
}
