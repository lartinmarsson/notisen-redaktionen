"use client";

import { ShieldCheck } from "lucide-react";
import { PROVIDER_NOTICE } from "../dialogs/provider-notice";
import { useShell } from "../shell/shell-context";
import { ReviewSettingsSection } from "./review-settings";
import { MySlackIdSection } from "../slack/slack-identity";
import { LinkedComputers } from "./linked-computers";

export function GeneralSection() {
  const { me } = useShell();
  return (
    <div className="flex max-w-xl flex-col gap-6">
      <dl className="grid grid-cols-[110px_1fr] gap-y-2.5 text-[14px]">
        <dt className="text-text-3">Namn</dt>
        <dd className="font-medium">{me.name}</dd>
        <dt className="text-text-3">E-post</dt>
        <dd>{me.email}</dd>
        <dt className="text-text-3">Roll</dt>
        <dd>{me.role === "admin" ? "Admin" : "Medlem"}</dd>
      </dl>
      <ReviewSettingsSection />
      <LinkedComputers />
      <MySlackIdSection />
      <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-2 p-4">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-text-2" aria-hidden />
        <div className="text-[13.5px] leading-relaxed text-text-2">
          <p className="font-medium text-text">Vart det du skriver tar vägen</p>
          <p className="mt-1">{PROVIDER_NOTICE}</p>
          <p className="mt-2">
            Kollegor ser bara dina bots namn, etikett, område och status – aldrig samtal, minne eller instruktioner.
          </p>
        </div>
      </div>
    </div>
  );
}
