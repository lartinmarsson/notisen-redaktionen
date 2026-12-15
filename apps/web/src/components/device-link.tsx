"use client";

import { DEVICE_CLIENT_NAMES, type DeviceRequest } from "@redaktionen/shared";
import { ArrowRight, CheckCircle2, Laptop, ShieldAlert, Smartphone, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/queries";
import { Button } from "./ui/button";
import { ErrorText, TextInput } from "./ui/field";
import { Spinner } from "./ui/spinner";
import { StringerMark } from "./ui/stringer-mark";

const codeFormat = (raw: string) => {
  const clean = raw.replace(/[\s-]/g, "").toUpperCase().slice(0, 8);
  return clean.length > 4 ? clean.slice(0, 4) + "-" + clean.slice(4) : clean;
};

// Always enter the code shown in the app. Do not populate it from a link, a referrer or storage.
export function DeviceLink() {
  const me = useMe();
  const router = useRouter();
  const [code, setCode] = useState("");
  const [review, setReview] = useState<DeviceRequest | null>(null);
  const [decision, setDecision] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const signIn = "/logga-in?returnTo=%2Fkoppla-app";

  useEffect(() => {
    if (me.error instanceof ApiError && me.error.status === 401) router.replace(signIn);
  }, [router, me.error]);

  useEffect(() => {
    if (review || decision !== null) title.current?.focus();
    if (!review || decision !== null) return;
    const timeout = setTimeout(() => {
      setError("Tiden gick ut. Hämta en ny kod i appen.");
      setReview(null);
      setCode("");
    }, review.expiresIn * 1000);
    return () => clearTimeout(timeout);
  }, [review, decision]);

  const submit = async (approve?: boolean) => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      if (review && approve !== undefined) {
        await api.decideDevice(code, review.confirmation, approve);
        setDecision(approve);
        setReview(null);
        setCode("");
      } else {
        setReview(await api.inspectDevice(code));
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return router.replace(signIn);
      if (err instanceof ApiError && err.status === 410) {
        setReview(null);
        setCode("");
        return setError("Koden gäller inte längre. Hämta en ny kod i appen.");
      }
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const user = me.data?.user;
  const phone = review?.client === "ios";
  const DeviceIcon = phone ? Smartphone : Laptop;
  return (
    <div data-testid="link-computer" className="w-full max-w-[410px] rounded-[22px] border border-line bg-surface px-6 py-7 text-center shadow-pop sm:px-8 sm:py-8 dark:border-white/15">
      <div className="flex items-center justify-center gap-2 text-xl font-bold tracking-tight">
        <StringerMark size={30} />Stringer
      </div>
      {!user ? (
        <div className="mt-6 flex flex-col items-center gap-4">
          {me.error && !(me.error instanceof ApiError && me.error.status === 401) ? (
            <><ErrorText error={errorMessage(me.error)} /><Button onClick={() => void me.refetch()}>Försök igen</Button></>
          ) : <Spinner label="Kontrollerar inloggningen" />}
        </div>
      ) : (
        <>
          <h1 className="mt-6 text-[22px] leading-7 font-semibold tracking-tight outline-none" ref={title} tabIndex={-1}>
            {decision !== null ? decision ? "Kopplingen är godkänd" : "Kopplingen avbröts"
              : review ? phone ? "Godkänn denna iPhone?" : "Godkänn den här datorn?" : "Koppla en enhet"}
          </h1>
          {decision !== null ? (
            <>
              {decision ? <CheckCircle2 aria-hidden className="mx-auto my-5 size-10 text-ok" /> : <XCircle aria-hidden className="mx-auto my-5 size-10 text-text-2" />}
              <p className="text-sm leading-relaxed text-text-2">
                {decision ? "Gå tillbaka till appen inom 30 sekunder för att slutföra inloggningen. Du kan logga ut enheten under Inställningar → Allmänt."
                  : "Appen fick ingen åtkomst. Du kan stänga den här fliken."}
              </p>
              <Link className="mt-6 inline-flex min-h-11 items-center gap-2 text-sm font-medium hover:underline" href="/">Öppna Stringer <ArrowRight className="size-4" aria-hidden /></Link>
            </>
          ) : (
            <>
              <p className="mt-2 text-sm text-text-2 [overflow-wrap:anywhere]">{user.email}</p>
              {!review ? (
                <form className="mt-6 text-left" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
                  <label htmlFor="device-code" className="text-sm font-medium">Kod från datorappen eller iPhone</label>
                  <TextInput id="device-code" placeholder="ABCD-EFGH" autoComplete="off" autoCapitalize="characters" spellCheck={false}
                    className="mt-2 h-14 text-center font-mono text-2xl font-semibold tracking-[.14em] placeholder:text-text-3/60"
                    disabled={busy} value={code}
                    onChange={(e) => { setError(null); setCode(codeFormat(e.target.value)); }} />
                  <p className="mt-3 text-[13px] leading-5 text-text-2">Ange bara en kod som visas på din egen enhet. Använd aldrig en kod som någon skickat till dig.</p>
                  <Button type="submit" variant="primary" className="mt-5 h-11 w-full" disabled={busy || code.length !== 9}>
                    {busy ? "Kontrollerar …" : "Kontrollera kod"}
                  </Button>
                  <Link className="mt-2 flex min-h-10 items-center justify-center text-sm text-text-2 hover:underline" href="/">Tillbaka till Stringer</Link>
                </form>
              ) : (
                <div className="mt-5">
                  <div className="rounded-xl border border-line bg-surface-2 p-4">
                    <div className="flex items-center justify-center gap-2 text-sm"><DeviceIcon className="size-4" aria-hidden />Stringer för {DEVICE_CLIENT_NAMES[review.client]}</div>
                    <div className="mt-1 font-mono text-xl font-semibold tracking-widest">{code}</div>
                  </div>
                  <p className="mt-4 flex gap-2 text-left text-[13px] leading-5 text-text-2"><ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                    Kontrollera att koden stämmer. Enheten får tillgång till dina chattar, botar och appar med dina behörigheter.</p>
                  <div className="mt-5 grid grid-cols-2 gap-2">
                    <Button disabled={busy} className="h-11" onClick={() => void submit(false)}>Neka</Button>
                    <Button disabled={busy} className="h-11" variant="primary" onClick={() => void submit(true)}>Godkänn</Button>
                  </div>
                </div>
              )}
              {error && <div className="mt-4 text-left"><ErrorText error={error} /></div>}
            </>
          )}
        </>
      )}
    </div>
  );
}
