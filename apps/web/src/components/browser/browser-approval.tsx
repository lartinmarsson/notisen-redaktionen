"use client";

import type { BrowserApproval } from "@redaktionen/shared";
import { Globe, ImageOff, KeyRound } from "lucide-react";
import { useState } from "react";
import { screenshotUrl } from "@/lib/browser-queries";

/** The page's names for elements (ARIA roles), in Swedish with the definite article. */
const ROLE_NAMES: Record<string, string> = {
  button: "knappen",
  link: "länken",
  textbox: "textfältet",
  searchbox: "sökfältet",
  checkbox: "kryssrutan",
  radio: "alternativet",
  combobox: "listan",
  listbox: "listan",
  option: "alternativet",
  menuitem: "menyvalet",
  tab: "fliken",
  switch: "reglaget",
  slider: "reglaget",
  spinbutton: "sifferfältet",
  img: "bilden",
  heading: "rubriken",
  cell: "cellen",
  row: "raden",
};

function roleName(role: string): string {
  return ROLE_NAMES[role] ?? `elementet (${role})`;
}

/** The action in plain Swedish, as one headline: what, on which element, with which text or key. */
export function browserActionHeadline(b: BrowserApproval): string {
  switch (b.action) {
    case "click":
      return b.target ? `Klicka på ${roleName(b.target.role)} ”${b.target.name}”` : "Klicka på sidan";
    case "type":
      return b.target ? `Skriva i ${roleName(b.target.role)} ”${b.target.name}”${b.key ? " och trycka Enter" : ""}` : "Skriva på sidan";
    case "key":
      return `Trycka på tangenten ${b.key ?? ""}`.trim();
    case "fill_login":
      return b.login ? `Fylla i inloggningen ”${b.login.title}” från valvet` : "Fylla i en inloggning från valvet";
  }
}

function Screenshot({ b }: { b: BrowserApproval }) {
  const [failed, setFailed] = useState(false);
  if (!b.screenshotId) return null;
  if (failed) {
    return (
      <p className="flex items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-text-3">
        <ImageOff className="size-3.5" aria-hidden />
        Skärmbilden kunde inte visas.
      </p>
    );
  }
  const alt = `Skärmbild av ${b.domain} när boten frågade${b.target ? `. ${roleName(b.target.role)} ”${b.target.name}” är inringad` : ""}.`;
  return (
    <a href={screenshotUrl(b.screenshotId)} target="_blank" rel="noreferrer" className="block" title="Öppna skärmbilden i full storlek">
      <img
        src={screenshotUrl(b.screenshotId)}
        alt={alt}
        className="max-h-[340px] w-full rounded-lg border border-line bg-surface-2 object-contain object-top"
        onError={() => setFailed(true)}
        data-testid="browser-screenshot"
      />
    </a>
  );
}

/**
 * A browser card's body (W-07): the page as it was when the bot asked (target outlined), the
 * action in words with the exact text or key, and the site. Never the password (fill_login).
 */
export function BrowserApprovalView({ browser: b, botName }: { browser: BrowserApproval; botName: string }) {
  return (
    <div className="flex flex-col gap-3" data-testid="browser-approval" data-action={b.action}>
      <Screenshot b={b} />
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[13px]">
        {b.target && (
          <>
            <dt className="text-text-3">{b.action === "type" ? "Fält" : "Element"}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]" data-testid="browser-target">
              {roleName(b.target.role)} ”{b.target.name}”
            </dd>
          </>
        )}
        {b.action === "type" && (
          <>
            <dt className="text-text-3">Text</dt>
            <dd className="min-w-0">
              <span
                className="inline-block max-w-full rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[12.5px] whitespace-pre-wrap [overflow-wrap:anywhere]"
                data-testid="browser-text"
              >
                {b.text ?? ""}
              </span>
            </dd>
          </>
        )}
        {b.key && (
          <>
            <dt className="text-text-3">{b.action === "type" ? "Sedan" : "Tangent"}</dt>
            <dd data-testid="browser-key">
              <kbd className="rounded border border-line-strong bg-surface px-1.5 py-0.5 font-mono text-[12px]">{b.key}</kbd>
            </dd>
          </>
        )}
        {b.login && (
          <>
            <dt className="text-text-3">Inloggning</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]" data-testid="browser-login">
              {b.login.title} <span className="text-text-3">· användare</span> {b.login.username}
            </dd>
          </>
        )}
        <dt className="text-text-3">Sajt</dt>
        <dd className="min-w-0">
          <span className="flex items-center gap-1 font-medium" data-testid="browser-domain">
            <Globe className="size-3.5 shrink-0 text-text-3" aria-hidden />
            {b.domain}
          </span>
          <span className="block truncate text-xs text-text-3" title={b.url}>
            {b.url}
          </span>
        </dd>
      </dl>
      {b.action === "fill_login" && (
        <p className="flex items-start gap-2 text-[12.5px] text-text-2" data-testid="browser-password-note">
          <KeyRound className="mt-0.5 size-3.5 shrink-0 text-text-3" aria-hidden />
          {botName} ser aldrig lösenordet: hubben fyller i det direkt på sidan.
        </p>
      )}
    </div>
  );
}
