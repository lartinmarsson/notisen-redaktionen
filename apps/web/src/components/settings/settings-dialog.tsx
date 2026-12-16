"use client";

import { Dialog as RDialog } from "radix-ui";
import { CalendarClock, Gauge, Plug, Smartphone, X } from "lucide-react";
import Link from "next/link";
import { useConnectors, useDevMode } from "@/lib/queries";
import { type SettingsSection, useShell } from "../shell/shell-context";
import { AboutYouSection } from "./about-you-section";
import { AdminSection } from "./admin-section";
import { AppSection } from "./app-section";
import { BotsAdminSection } from "./bots-admin";
import { SubstitutesSection } from "./substitutes-section";
import { ConnectorsAdmin } from "./connectors-admin";
import { DesignSection } from "./design-section";
import { GeneralSection } from "./general-section";
import { NotificationsSection } from "./notifications-section";
import { OutboxSection } from "./outbox-section";
import { PeopleSection } from "./people-admin";
import { UsageSection } from "./usage-section";
import { VaultSection } from "./vault-section";

const TITLES: Record<SettingsSection, string> = {
  general: "Allmänt",
  app: "App",
  design: "Design",
  about: "Om dig",
  notifications: "Notiser och brief",
  substitutes: "Ersättare",
  vault: "Valv",
  people: "Personer",
  bots: "Alla bots",
  usage: "Usage",
  admin: "Admin",
  connectors: "Kopplingar",
  outbox: "Utkorg (utvecklingsläge)",
};

const PAGE_LINK =
  "flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left text-[14px] whitespace-nowrap text-text-2 hover:bg-surface-2";

function revealSection(node: HTMLButtonElement | null) {
  node?.scrollIntoView({ block: "nearest", inline: "center" });
}

/**
 * Automationer and Appar are pages of their own (/automationer, /kopplingar): the settings list links to them
 * and closes the dialog. Appar says when an account needs a new sign-in.
 */
function PageLinks({ onLeave }: { onLeave: () => void }) {
  const connectors = useConnectors();
  const needsSignIn = (connectors.data ?? []).filter((c) => c.status === "needs_auth").length;
  return (
    <>
      <span className="mx-1 w-px shrink-0 self-stretch bg-line sm:mx-1 sm:my-2 sm:h-px sm:w-auto" aria-hidden />
      <Link href="/automationer" onClick={onLeave} className={PAGE_LINK} data-testid="automations-link">
        <CalendarClock className="size-4 shrink-0 text-text-3" aria-hidden />
        Automationer
      </Link>
      <Link href="/kopplingar" onClick={onLeave} className={PAGE_LINK} data-testid="connectors-link">
        <Plug className="size-4 shrink-0 text-text-3" aria-hidden />
        Appar
        {needsSignIn > 0 && (
          <span className="ml-auto flex shrink-0 items-center gap-1 pl-1 text-[11px] font-semibold text-attention" data-testid="connectors-needs-auth">
            <span className="size-1.5 rounded-full bg-attention" aria-hidden />
            {needsSignIn === 1 ? "Behöver inloggning" : `${needsSignIn} behöver logga in`}
          </span>
        )}
      </Link>
    </>
  );
}

export function SettingsDialog({
  section,
  preset,
  onSectionChange,
}: {
  section: SettingsSection | null;
  /** Kopplingar: a ready-made connector's key to open the add form with. */
  preset?: string | null;
  onSectionChange: (s: SettingsSection | null) => void;
}) {
  const { me } = useShell();
  const devMode = useDevMode();
  const sections: SettingsSection[] = ["general", "app", "design", "about", "notifications", "substitutes", "vault"];
  if (me.role === "admin") sections.push("people", "bots", "usage", "admin", "connectors");
  if (devMode) sections.push("outbox");
  const current = section && sections.includes(section) ? section : "general";

  return (
    <RDialog.Root open={section !== null} onOpenChange={(o) => !o && onSectionChange(null)}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-[rgb(40_30_20/0.28)] backdrop-blur-[2px] dark:bg-black/60" />
        <RDialog.Content
          className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-surface focus:outline-none sm:inset-auto sm:top-1/2 sm:left-1/2 sm:h-[min(88dvh,720px)] sm:w-[min(calc(100vw-32px),920px)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:border sm:border-line sm:shadow-pop"
          data-testid="settings-dialog"
        >
          <RDialog.Description className="sr-only">Inställningar för ditt konto och Stringer</RDialog.Description>
          <div className="flex h-16 shrink-0 items-center justify-between border-b border-line px-6">
            <RDialog.Title className="text-[17px] font-semibold tracking-[-0.01em]">Inställningar</RDialog.Title>
            <RDialog.Close aria-label="Stäng" className="inline-flex size-8 items-center justify-center rounded-lg text-text-2 hover:bg-surface-2">
              <X className="size-4" aria-hidden />
            </RDialog.Close>
          </div>
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <nav
              aria-label="Inställningar"
              className="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-bg/60 p-2 sm:w-56 sm:flex-col sm:border-r sm:border-b-0 sm:p-3"
            >
              {sections.map((s) => (
                <button
                  key={s}
                  ref={current === s ? revealSection : undefined}
                  type="button"
                  aria-current={s === current ? "page" : undefined}
                  onClick={() => onSectionChange(s)}
                  className={`flex min-h-11 shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left text-[14px] whitespace-nowrap sm:min-h-0 ${
                    s === current ? "bg-accent-soft font-medium text-accent-text" : "text-text-2 hover:bg-surface-2"
                  }`}
                  data-testid={`settings-nav-${s}`}
                >
                  {s === "app" && <Smartphone className="size-4 shrink-0" aria-hidden />}
                  {s === "usage" && <Gauge className="size-4 shrink-0" aria-hidden />}
                  {TITLES[s]}
                </button>
              ))}
              <PageLinks onLeave={() => onSectionChange(null)} />
            </nav>
            <div key={current} className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-5 sm:px-7">
              <h2 className="mb-4 text-[17px] font-semibold">{TITLES[current]}</h2>
              {current === "general" && <GeneralSection />}
              {current === "app" && <AppSection />}
              {current === "design" && <DesignSection />}
              {current === "about" && <AboutYouSection />}
              {current === "notifications" && <NotificationsSection />}
              {current === "vault" && <VaultSection />}
              {current === "substitutes" && <SubstitutesSection />}
              {current === "people" && <PeopleSection />}
              {current === "bots" && <BotsAdminSection />}
              {current === "usage" && <UsageSection />}
              {current === "admin" && <AdminSection />}
              {current === "connectors" && <ConnectorsAdmin initialPreset={preset} />}
              {current === "outbox" && <OutboxSection />}
            </div>
          </div>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
