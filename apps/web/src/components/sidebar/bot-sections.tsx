"use client";

import type { Bot, BotSection } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, MoreHorizontal } from "lucide-react";
import { ContextMenu, DropdownMenu } from "radix-ui";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { qk } from "@/lib/queries";
import { useShell } from "../shell/shell-context";
import { useToast } from "../ui/toast";
import { BotRow } from "./bot-row";
import { NO_SECTION, useSectionDrag } from "./use-section-drag";

const DROP_AREA = "rounded-xl data-[drop-active=true]:bg-accent-soft data-[drop-active=true]:ring-2 data-[drop-active=true]:ring-accent data-[drop-active=true]:ring-offset-2 data-[drop-active=true]:ring-offset-surface";

const CONTENT =
  "z-50 min-w-[190px] rounded-lg border border-line bg-surface p-1 text-[13.5px] shadow-pop focus:outline-none";
const ITEM =
  "flex h-8 cursor-default items-center rounded-md px-2.5 outline-none select-none data-[highlighted]:bg-surface-2 data-[disabled]:text-text-3";
const SEP = "my-1 h-px bg-line";

const COLLAPSED_KEY = "stringer.sections.collapsed";

/** Which sections are folded, remembered in this browser. */
function useCollapsed(): [Set<string>, (id: string) => void] {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  useEffect(() => {
    try {
      const stored: unknown = JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? "[]");
      if (Array.isArray(stored)) setCollapsed(new Set(stored.filter((x): x is string => typeof x === "string")));
    } catch {
      // Unreadable: everything open.
    }
  }, []);
  const toggle = (id: string) =>
    setCollapsed((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      try {
        window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {
        // Private mode: the choice lasts until the page is reloaded.
      }
      return next;
    });
  return [collapsed, toggle];
}

/**
 * Right-click (or a long press) on the menu itself, not on a bot, offers "Skapa sektion".
 * A bot row and a section heading have menus of their own, which win when they are what was clicked.
 */
export function CreateSectionArea({ children, className, testId }: { children?: React.ReactNode; className?: string; testId?: string }) {
  const shell = useShell();
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div className={className} data-testid={testId}>
          {children}
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className={CONTENT}>
          <ContextMenu.Item className={ITEM} onSelect={() => shell.openSectionDialog({ create: true })} data-testid="create-section">
            Skapa sektion
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

type SectionAction = { key: string; label: string; onSelect: () => void; disabled?: boolean; danger?: boolean; separatorBefore?: boolean };

function useSectionActions(section: BotSection, all: BotSection[]): SectionAction[] {
  const shell = useShell();
  const qc = useQueryClient();
  const toast = useToast();
  const index = all.findIndex((s) => s.id === section.id);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.sections });
    void qc.invalidateQueries({ queryKey: qk.bots });
  };
  const move = (by: -1 | 1) => {
    const ids = all.map((s) => s.id);
    const to = index + by;
    if (index < 0 || to < 0 || to >= ids.length) return;
    [ids[index], ids[to]] = [ids[to]!, ids[index]!];
    api
      .orderSections({ ids })
      .catch((err: unknown) => toast.error(err))
      .finally(refresh);
  };
  return [
    { key: "rename", label: "Byt namn", onSelect: () => shell.openSectionDialog({ rename: section }) },
    { key: "up", label: "Flytta upp", disabled: index <= 0, onSelect: () => move(-1) },
    { key: "down", label: "Flytta ned", disabled: index === all.length - 1, onSelect: () => move(1) },
    {
      key: "delete",
      label: "Ta bort sektionen",
      danger: true,
      separatorBefore: true,
      onSelect: () =>
        void api
          .deleteSection(section.id)
          .then(() => toast.info(`Sektionen ${section.name} är borttagen. Botarna ligger kvar.`))
          .catch((err: unknown) => toast.error(err))
          .finally(refresh),
    },
  ];
}

/** One section in the sidebar: its heading (folds, has a menu) and the bots sorted into it. */
export function BotSectionBlock({
  section,
  all,
  bots,
  activeId,
  collapsed,
  highlighted,
  onToggle,
  onNavigate,
}: {
  section: BotSection;
  all: BotSection[];
  bots: Bot[];
  activeId: string | null;
  collapsed: boolean;
  highlighted: boolean;
  onToggle: () => void;
  onNavigate?: () => void;
}) {
  const actions = useSectionActions(section, all);
  // The bot you are in is never hidden by a folded heading.
  const open = !collapsed || bots.some((b) => b.id === activeId);
  // Folded: the heading says if something in it wants you.
  const wantsYou = bots.some((b) => b.attention || (b.unreadCount ?? 0) > 0);
  return (
    <section className={`mt-3 md:mt-2 ${DROP_AREA}`} data-testid="bot-section" data-section-name={section.name}
      data-section-drop={section.id} data-drop-active={highlighted || undefined}>
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <div className="group/section flex items-center pr-1">
            <button
              type="button"
              aria-expanded={open}
              onClick={onToggle}
              data-testid="bot-section-toggle"
              className="flex min-w-0 flex-1 items-center gap-1 rounded-md py-1 pr-1 pl-2 text-left text-[13px] font-medium text-text-3 hover:text-text-2"
            >
              <span className="truncate">{section.name}</span>
              <ChevronRight
                className={`size-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""} ${open ? "opacity-0 group-hover/section:opacity-100" : ""}`}
                aria-hidden
              />
              {!open && wantsYou && <span className="ml-1 size-1.5 shrink-0 rounded-full bg-attention" data-testid="bot-section-dot" aria-label="Något här väntar på dig" />}
              {!open && <span className="tabular ml-auto pl-2 text-[12px]">{bots.length}</span>}
            </button>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger
                aria-label={`Fler val för sektionen ${section.name}`}
                data-testid="bot-section-menu"
                className="inline-flex size-6 items-center justify-center rounded-md text-text-3 opacity-100 hover:bg-surface-3 hover:text-text data-[state=open]:bg-surface-3 md:opacity-0 md:group-hover/section:opacity-100 md:focus-visible:opacity-100 md:data-[state=open]:opacity-100"
              >
                <MoreHorizontal className="size-3.5" aria-hidden />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className={CONTENT} align="end" sideOffset={4}>
                  {actions.map((a) => (
                    <div key={a.key}>
                      {a.separatorBefore && <DropdownMenu.Separator className={SEP} />}
                      <DropdownMenu.Item className={`${ITEM} ${a.danger ? "text-danger" : ""}`} disabled={a.disabled} onSelect={a.onSelect}>
                        {a.label}
                      </DropdownMenu.Item>
                    </div>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={CONTENT}>
            {actions.map((a) => (
              <div key={a.key}>
                {a.separatorBefore && <ContextMenu.Separator className={SEP} />}
                <ContextMenu.Item className={`${ITEM} ${a.danger ? "text-danger" : ""}`} disabled={a.disabled} onSelect={a.onSelect}>
                  {a.label}
                </ContextMenu.Item>
              </div>
            ))}
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {open && (
        <ul className="flex flex-col gap-px">
          {bots.map((b) => (
            <BotRow key={b.id} bot={b} active={b.id === activeId} movable onNavigate={onNavigate} />
          ))}
          {bots.length === 0 && (
            <li className="px-2 py-1.5 text-[13px] text-text-3" data-testid="bot-section-empty">
              Dra en bot hit eller använd botens meny.
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

/** The person's sections with their bots, in order, under the bots that are in no section. */
export function BotSections({
  sections,
  bots,
  activeId,
  onNavigate,
}: {
  sections: BotSection[];
  bots: Bot[];
  activeId: string | null;
  onNavigate?: () => void;
}) {
  const [collapsed, toggle] = useCollapsed();
  const { bindings, preview, visible, target } = useSectionDrag(bots, sections, (id) => {
    if (collapsed.has(id)) toggle(id);
  });
  const ids = new Set(sections.map((s) => s.id));
  const unsorted = visible.filter((b) => !b.sectionId || !ids.has(b.sectionId));
  return (
    <div {...bindings}>
      <div className={DROP_AREA} data-testid="unsectioned-bots" data-section-drop={NO_SECTION}
        data-drop-active={target === NO_SECTION || undefined}>
        {preview && !unsorted.length && (
          <div className="rounded-xl border border-dashed border-line-strong px-2 py-2 text-center text-[13px] text-text-2">
            Släpp här för att ta ur sektionen
          </div>
        )}
        <ul className="flex flex-col gap-px" aria-label="Botar utan sektion" data-testid="own-bots">
          {unsorted.map((b) => (
            <BotRow key={b.id} bot={b} active={b.id === activeId} movable={sections.length > 0} onNavigate={onNavigate} />
          ))}
          {visible.length === 0 && <li className="px-2 py-2 text-[13.5px] text-text-3">Inga synliga bots.</li>}
        </ul>
      </div>
      {sections.map((s) => (
        <BotSectionBlock
          key={s.id}
          section={s}
          all={sections}
          bots={visible.filter((b) => b.sectionId === s.id)}
          highlighted={target === s.id}
          activeId={activeId}
          collapsed={collapsed.has(s.id)}
          onToggle={() => toggle(s.id)}
          onNavigate={onNavigate}
        />
      ))}
      {preview}
    </div>
  );
}
