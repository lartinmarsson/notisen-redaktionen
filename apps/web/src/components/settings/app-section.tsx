"use client";

import { ArrowUpRight, BellRing, Check, Copy, Smartphone } from "lucide-react";
import { useState } from "react";
import { IPHONE_PREVIEW_URL } from "@/lib/iphone-preview";
import { isIos, isStandalone } from "@/lib/push";
import { useShell } from "../shell/shell-context";
import { Button } from "../ui/button";
import { LinkedComputers } from "./linked-computers";

const EXPO_GO = "https://apps.apple.com/se/app/expo-go/id982107779";
const STRINGER_HOST = "stringer.notisenmedia.se";
const STRINGER_URL = `https://${STRINGER_HOST}`;

// An ordinary link would stay inside Expo Go. Copy only the public address,
// never the current workspace path, query parameters or device pairing code.
function SafariAddress() {
  const [copy, setCopy] = useState<"ready" | "copied" | "manual">("ready");
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="font-medium text-text select-all [overflow-wrap:anywhere]">{STRINGER_URL}</span>
      <Button size="sm" className="min-h-11" onClick={async () => {
        try { await navigator.clipboard.writeText(STRINGER_URL); setCopy("copied"); }
        catch { setCopy("manual"); }
      }}>
        {copy === "copied" ? <Check className="size-4 text-ok" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        <span aria-live="polite">{copy === "copied" ? "Adressen kopierad" : "Kopiera adressen"}</span>
      </Button>
      {copy === "manual" && <p role="status">Håll fingret på adressen och välj Kopiera.</p>}
    </div>
  );
}

function HomeScreenPush({ expo }: { expo: boolean }) {
  const { openSettings } = useShell();
  const installed = !expo && isIos() && isStandalone();
  return (
    <div className="mt-3 space-y-2 text-sm leading-5 text-text-2">
      <h4 className="flex flex-wrap items-center gap-1.5 font-semibold text-text">
        <BellRing className="size-4 text-accent-text" aria-hidden />
        Pushnotiser från hemskärmen
        <span className="text-xs font-normal text-text-2">iOS 16.4 eller senare</span>
      </h4>
      {expo && <p>Du använder redan Stringer för iPhone i Expo Go. Expo Go saknar pushnotiser.</p>}
      {!installed && (
        <ol className="list-decimal space-y-1.5 pl-5 marker:font-semibold marker:text-accent-text">
          <li className="pl-1">
            {expo ? <>Kopiera adressen och öppna den i Safari.<SafariAddress /></> : (
              <>Öppna <strong className="font-semibold text-text [overflow-wrap:anywhere]">{STRINGER_HOST}</strong> i Safari på din iPhone.</>
            )}
          </li>
          <li className="pl-1">Välj <strong className="font-semibold text-text">Dela → Lägg till på hemskärmen</strong> och tryck på Lägg till.</li>
          <li className="pl-1">Öppna Stringer från den nya ikonen och logga in.</li>
        </ol>
      )}
      <p>
        Öppna <strong className="font-semibold text-text">Inställningar → Notiser och brief</strong>. Välj{" "}
        <strong className="font-semibold text-text">Slå på</strong>, tillåt notiser och välj <strong className="font-semibold text-text">Testa på den här enheten</strong>.
      </p>
      {installed && (
        <Button variant="primary" className="min-h-11" onClick={() => openSettings("notifications")}>
          Öppna Notiser och brief
        </Button>
      )}
    </div>
  );
}

function PreviewCode() {
  const [unavailable, setUnavailable] = useState(false);
  const [copy, setCopy] = useState<"ready" | "copied" | "manual">("ready");
  return (
    <div className="mx-auto flex w-full max-w-[194px] flex-col items-center text-center">
      {unavailable ? (
        <p role="status" className="py-4 text-[13px] text-text-2">QR-koden kunde inte visas. Kopiera länken och öppna den på din iPhone.</p>
      ) : (
        <img src="/iphone-preview/qr.svg" alt="QR-kod för att öppna Stringer i Expo Go" width={194} height={194}
          className="aspect-square w-full rounded-xl border border-line bg-white p-2" onError={() => setUnavailable(true)} />
      )}
      <button type="button" className="mt-1 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-text-2 hover:bg-surface-2 hover:text-text"
        onClick={async () => {
          try { await navigator.clipboard.writeText(IPHONE_PREVIEW_URL); setCopy("copied"); }
          catch { setCopy("manual"); }
        }}>
        {copy === "copied" ? <Check className="size-4 text-ok" aria-hidden /> : <Copy className="size-4" aria-hidden />}
        <span aria-live="polite">{copy === "copied" ? "Länken kopierad" : "Kopiera länken"}</span>
      </button>
      {copy === "manual" && (
        <div role="status" className="w-full text-xs text-text-2">
          Markera och kopiera länken
          <code className="mt-1 block rounded-md bg-surface-2 p-2 text-text select-all [overflow-wrap:anywhere]">{IPHONE_PREVIEW_URL}</code>
        </div>
      )}
    </div>
  );
}

function IPhonePreview({ onPhone }: { onPhone: boolean }) {
  return (
    <div className={onPhone ? "mt-3" : "mt-4 grid items-start gap-5 min-[856px]:grid-cols-[1fr_194px]"}>
      <ol className="list-decimal space-y-3 pl-5 text-sm leading-5 text-text-2 marker:font-semibold marker:text-accent-text">
        <li className="pl-1">
          <a className="inline-flex min-h-11 items-center gap-1 rounded-sm font-semibold text-accent-text underline underline-offset-4 min-[856px]:min-h-0"
            href={EXPO_GO} target="_blank" rel="noopener noreferrer">
            Installera Expo Go <ArrowUpRight className="size-4 shrink-0" aria-hidden />
            <span className="sr-only">från App Store (öppnas i ny flik)</span>
          </a>
          <p>Hämta appen från App Store på din iPhone.</p>
        </li>
        <li className="pl-1">
          {onPhone ? (
            <a href={IPHONE_PREVIEW_URL} rel="noreferrer" className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-line-strong px-3 font-medium text-text hover:bg-surface-2">
              Öppna i Expo Go <ArrowUpRight className="size-4 shrink-0" aria-hidden />
            </a>
          ) : (
            <>
              <strong className="font-semibold text-text">Skanna QR-koden</strong>
              <p>Öppna Kamera på din iPhone, rikta den mot koden och välj att öppna i Expo Go.</p>
            </>
          )}
        </li>
        <li className="pl-1">
          <strong className="font-semibold text-text">Koppla din iPhone</strong>
          <p>Kopiera engångskoden i appen. Logga in med ditt jobbkonto i webbläsaren, klistra in koden och godkänn. Gå tillbaka till Expo Go inom 30 sekunder.</p>
        </li>
      </ol>
      {!onPhone && <PreviewCode />}
    </div>
  );
}

export function AppSection() {
  // Never offer the custom scheme inside Electron or from Expo Go itself.
  const ua = typeof window === "undefined" ? "" : navigator.userAgent;
  const expo = /\bStringer-iOS\//i.test(ua);
  const onPhone = /\biPhone\b/i.test(ua) && !/\bElectron\//i.test(ua) && !window.stringerUpdates;
  return (
    <div className="space-y-6">
      <section aria-labelledby="iphone-preview-title" className="rounded-xl border border-line p-4 sm:p-5">
        <h3 id="iphone-preview-title" className="flex items-center gap-2 text-[15px] font-semibold">
          <Smartphone className="size-4 shrink-0 text-accent-text" aria-hidden />Stringer för iPhone
        </h3>
        <HomeScreenPush expo={expo} />
        {!expo && (
          <details className="mt-4 border-t border-line pt-2" open={!onPhone}>
            <summary className="cursor-pointer py-3 text-sm font-semibold text-text">
              Expo Go <span className="font-normal text-text-2">· Testversion utan pushnotiser</span>
            </summary>
            <IPhonePreview onPhone={onPhone} />
          </details>
        )}
      </section>
      <LinkedComputers />
    </div>
  );
}
