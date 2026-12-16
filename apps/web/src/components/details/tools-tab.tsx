"use client";

import type {
  Bot,
  BotConnector,
  BotTool,
  BotToolLoading,
  BotToolsResponse,
  ToolLoading,
  ToolRule,
  UpdateToolRuleRequest,
} from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, CircleAlert, Globe, Info, Lock, Plug, Search, Wrench } from "lucide-react";
import Link from "next/link";
import { Fragment, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import {
  APP_ACCESS_CHOICES,
  APP_ACCESS_FREE_NOTE,
  APP_ACCESS_HELP,
  APP_ACCESS_LABELS,
  type AppAccessChoice,
  appAccessChoice,
  appAccessRequest,
  CATEGORY_LABELS,
  connectorToolName,
  RULE_LABELS,
  RULE_ORDER,
  isBrowserTool,
  toolDescription,
  toolName,
} from "@/lib/labels";
import { qk, refresh, useTools, useUpdateBot } from "@/lib/queries";
import { BotBrowserSection } from "../browser/bot-browser-section";
import { ConnectionStatusBadge } from "../connectors/connection-status";
import { ConnectorIcon } from "../connectors/connector-icon";
import { AppAcceptLabels } from "../settings/accept-labels";
import { Badge } from "../ui/badge";
import { ErrorText, Select, TextInput } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { useToast } from "../ui/toast";
import { limitsSentence, ToolLimitsEditor } from "./tool-limits";

function replaceTool(data: BotToolsResponse, tool: BotTool): BotToolsResponse {
  const swap = (list: BotTool[]) => list.map((t) => (t.name === tool.name ? tool : t));
  return {
    ...data,
    tools: swap(data.tools),
    connectors: data.connectors.map((c) => ({ ...c, tools: swap(c.tools) })),
  };
}

/**
 * One tool, one row: name, Läs/Skriv, the rule as a compact choice and on/off. What it does is
 * behind the info mark. The rule choice offers only what the hub allows (BotTool.allowedRules):
 * click, type and key have no "Tillåt" for the whole tool, only per site.
 */
export function ToolItem({ bot, tool, host }: { bot: Bot; tool: BotTool; host?: string | null }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [info, setInfo] = useState(false);
  // Tillåt inom gränser: the conditions are written before the rule is saved.
  const [editingLimits, setEditingLimits] = useState(false);
  const store = async (body: UpdateToolRuleRequest) => {
    const res = await api.updateTool(bot.id, tool.name, body);
    qc.setQueryData<BotToolsResponse>(qk.tools(bot.id), (old) => (old ? replaceTool(old, res.tool) : old));
    // A connector tool switched on or off changes how many tools reach the model (toolLoading).
    if (tool.connectorId !== null) void refresh(qc, { queryKey: qk.tools(bot.id) });
  };
  const save = async (body: UpdateToolRuleRequest) => {
    try {
      await store(body);
    } catch (err) {
      toast.error(err);
    }
  };
  const chooseRule = (rule: ToolRule) => {
    if (rule === "allow_within") return setEditingLimits(true);
    setEditingLimits(false);
    void save({ rule });
  };
  const fromConnector = tool.connectorId !== null;
  const name = fromConnector ? (tool.title ?? connectorToolName(tool.name)) : toolName(tool.name);
  const description = fromConnector ? tool.description : toolDescription(tool.name, tool.description);
  const selectId = `rule-${bot.id}-${tool.name}`;
  const infoId = `${selectId}-info`;
  // "Tillåt inom gränser" only where the hub offers it (never delete, pay, sign or an unreviewed app tool).
  const rules = RULE_ORDER.filter((r) =>
    r === "allow_within" ? !!tool.allowedRules?.includes(r) || r === tool.rule : !tool.allowedRules || tool.allowedRules.includes(r) || r === tool.rule,
  );
  const limits = tool.limits ?? [];
  const perSiteOnly = !fromConnector && isBrowserTool(tool.name) && !!tool.allowedRules && !tool.allowedRules.includes("allow");
  const free = bot.autonomy === "free";
  const relayOrder = free && host === "relay.notisen.se" && connectorToolName(tool.name) === "unpublish_post" &&
    tool.reviewed && tool.isDefaultRule && tool.offered;
  return (
    <li className="flex flex-col py-2" data-testid="tool-item" data-tool={tool.name}>
      <div className="flex min-h-9 items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5">
          <span className={`min-w-0 break-words text-[14px] font-medium ${tool.enabled ? "" : "text-text-3"}`}>
            {name}
          </span>
          <span className="shrink-0 text-[12px] text-text-3" data-testid="tool-class">
            {tool.toolClass === "read" ? "Läs" : "Skriv"}
          </span>
          {tool.forbidden && <Lock className="size-3 shrink-0 text-text-3" aria-label="Spärrad" role="img" />}
          <button
            type="button"
            aria-expanded={info}
            aria-controls={infoId}
            aria-label={`Om ${name}`}
            onClick={() => setInfo(!info)}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-text-3 hover:bg-surface-2 hover:text-text"
            data-testid="tool-info"
          >
            <Info className="size-3.5" aria-hidden />
          </button>
        </div>
        {tool.forbidden ? (
          <span className="shrink-0 text-[12.5px] text-text-3">Spärrad</span>
        ) : (
          <>
            <label htmlFor={selectId} className="sr-only">
              Regel för {name}
            </label>
            <Select
              id={selectId}
              className="h-8 w-auto shrink-0 pr-7 text-[13px] [field-sizing:content]"
              value={editingLimits ? "allow_within" : tool.rule}
              disabled={!tool.enabled}
              onChange={(e) => chooseRule(e.target.value as ToolRule)}
              data-testid="tool-rule"
              title={relayOrder
                ? "Standard · du kan ge en direkt order om ett bestämt Facebook-inlägg"
                : `${RULE_LABELS[tool.rule]}${tool.isDefaultRule ? " (standard)" : " (egen regel)"}${perSiteOnly ? " · tillåts bara per sajt" : ""}`}
              data-per-site-only={perSiteOnly || undefined}
            >
              {rules.map((r) => (
                <option key={r} value={r}>
                  {relayOrder && r === tool.rule ? "Standard" : RULE_LABELS[r]}
                </option>
              ))}
            </Select>
          </>
        )}
        <Switch label={`${name} på`} checked={tool.enabled && !tool.forbidden} disabled={tool.forbidden} onCheckedChange={(v) => void save({ enabled: v })} />
      </div>
      {editingLimits ? (
        <ToolLimitsEditor
          limits={tool.rule === "allow_within" ? limits : []}
          parameters={tool.parameters}
          toolLabel={name}
          onCancel={() => setEditingLimits(false)}
          onSave={async (next) => {
            try {
              await store({ rule: "allow_within", limits: next });
              setEditingLimits(false);
              return null;
            } catch (err) {
              return errorMessage(err);
            }
          }}
        />
      ) : (
        tool.rule === "allow_within" &&
        limits.length > 0 && (
          <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-text-2" data-testid="tool-limits-summary">
            <span className="[overflow-wrap:anywhere]">{limitsSentence(limits)}.</span>
            {tool.enabled && (
              <button type="button" className="font-medium text-accent-text hover:underline" onClick={() => setEditingLimits(true)} data-testid="tool-limits-edit">
                Ändra
              </button>
            )}
          </p>
        )
      )}
      {!tool.reviewed && !tool.forbidden && (
        <p className="text-xs text-attention" data-testid="unreviewed-note">
          {free ? "Kör fritt hoppar över verktyget tills en admin har granskat det." : "Verktyget kräver ditt godkännande tills en admin har granskat det."}
        </p>
      )}
      <div id={infoId} className={info ? "mt-1 flex flex-col gap-1.5 rounded-lg bg-surface-2 px-3 py-2" : "sr-only"} data-testid="tool-description">
        <p className="text-[13px] leading-snug text-text-2 [overflow-wrap:anywhere]">{description}</p>
        {fromConnector && tool.title && <code className="text-xs text-text-3">{connectorToolName(tool.name)}</code>}
        {tool.categories.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {tool.categories.map((c) => (
              <Badge key={c} tone="attention">
                {CATEGORY_LABELS[c]}
              </Badge>
            ))}
          </div>
        )}
        {tool.forbidden && <p className="text-xs text-text-3">Utförs aldrig, oavsett regel eller godkännande.</p>}
        {!tool.forbidden && (
          <p className="text-xs text-text-3">
            {tool.isDefaultRule ? "Standardregeln gäller." : "Din egen regel för den här boten gäller."}
            {relayOrder
              ? " Du kan be boten att avpublicera ett specifikt Facebook-inlägg i din privata chatt. En annan av dina bots i Kör fritt kan också lämna över din order."
              : free && " I Kör fritt hoppar boten över åtgärder som kräver godkännande."}
          </p>
        )}
      </div>
    </li>
  );
}

/** Asks the owner before it runs: its rule asks, or an admin has not reviewed it. */
function asksFirst(t: BotTool): boolean {
  return t.enabled && !t.forbidden && (t.rule === "ask" || t.rule === "ask_once_per_run" || !t.reviewed);
}

/** ["12 verktyg", "3 frågar först"]: shown as "12 verktyg · 3 frågar först". */
function toolCountParts(tools: BotTool[], bot: Bot): string[] {
  const ask = bot.autonomy === "free" ? 0 : tools.filter(asksFirst).length;
  return [`${tools.length} verktyg`, ...(ask > 0 ? [`${ask} frågar först`] : [])];
}

/** A tool matches the search on its Swedish name, its technical name or what it does. */
function matchesTool(t: BotTool, q: string): boolean {
  if (!q) return true;
  const fromConnector = t.connectorId !== null;
  const name = fromConnector ? (t.title ?? connectorToolName(t.name)) : toolName(t.name);
  const description = fromConnector ? t.description : toolDescription(t.name, t.description);
  return [name, t.name, description].some((s) => s?.toLowerCase().includes(q));
}

/**
 * One app (or the built-in tools) as a section that folds: the header says what is set and what needs
 * attention; the tools are in the body. The body stays in the page when folded (hidden), so a rule
 * being edited keeps its state. `action` sits beside the toggle (a link cannot be inside a button).
 */
function ToolSection({
  sectionId,
  open,
  onToggle,
  icon,
  title,
  badge,
  summary,
  action,
  children,
  ...rest
}: {
  sectionId: string;
  open: boolean;
  onToggle: () => void;
  icon: React.ReactNode;
  title: string;
  badge?: React.ReactNode;
  /** Parts joined with " · "; a line only breaks between parts. */
  summary: string[];
  action?: React.ReactNode;
  children: React.ReactNode;
} & { [data: `data-${string}`]: string | undefined }) {
  const bodyId = `${sectionId}-body`;
  const titleId = `${sectionId}-title`;
  return (
    <section className="rounded-xl border border-line bg-surface" aria-labelledby={titleId} data-open={open} {...rest}>
      <div className="flex items-center gap-1 pr-2">
        <h3 className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={onToggle}
            className="flex w-full min-w-0 items-center gap-2.5 rounded-xl py-2.5 pl-3 pr-1 text-left hover:bg-surface-2/60"
            data-testid="tool-section-toggle"
          >
            <ChevronRight className={`size-4 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
            {icon}
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span id={titleId} className="min-w-0 break-words text-[14px] font-semibold">
                  {title}
                </span>
                {badge}
              </span>
              <span className="text-[12.5px] font-normal leading-snug text-text-3" data-testid="tool-section-summary">
                {summary.map((part, i) => (
                  <Fragment key={i}>
                    {i > 0 && " · "}
                    <span className="whitespace-nowrap">{part}</span>
                  </Fragment>
                ))}
              </span>
            </span>
          </button>
        </h3>
        {action}
      </div>
      <div id={bodyId} hidden={!open} className={open ? "flex flex-col gap-2.5 border-t border-line px-3 pt-2.5 pb-1" : "hidden"}>
        {children}
      </div>
    </section>
  );
}

/** Under Läs only what the model is actually offered (reviewed read tools) is listed, plus read tools the owner switched off or blocked here, so they can be switched back on. */
function listedTools(group: BotConnector): BotTool[] {
  return group.access === "read" && group.connector.status === "connected"
    ? group.tools.filter((t) => t.offered || ((!t.enabled || t.rule === "block") && t.reviewed && t.toolClass === "read"))
    : group.tools;
}

function ConnectorGroup({
  bot,
  group,
  query,
  open,
  onToggle,
}: {
  bot: Bot;
  group: BotConnector;
  query: string;
  open: boolean;
  onToggle: () => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { connector, access, tools } = group;
  const choice = appAccessChoice(access, group.writeRule);
  const accessId = `access-${bot.id}-${connector.id}`;
  const connected = connector.status === "connected";
  const listed = listedTools(group);
  const visible = listed.filter((t) => matchesTool(t, query));
  const hidden = tools.length - listed.length;
  const needsConnect = !connected && connector.status !== "disabled";
  const accessLabel = bot.autonomy === "free" && access === "read_write" ? "Läsa och skriva · Kör fritt" : APP_ACCESS_LABELS[choice];
  const summary = access === "off" ? [APP_ACCESS_LABELS.off] : [accessLabel, ...toolCountParts(listed, bot)];

  const setAccess = async (next: AppAccessChoice) => {
    setBusy(true);
    setError(null);
    try {
      const req = appAccessRequest(next);
      const res = await api.setBotConnectorAccess(bot.id, connector.id, req.access, req.writeRule);
      qc.setQueryData<BotToolsResponse>(qk.tools(bot.id), (old) =>
        old ? { ...old, connectors: old.connectors.map((c) => (c.connector.id === connector.id ? res.connector : c)) } : old,
      );
      void refresh(qc, { queryKey: qk.tools(bot.id) });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ToolSection
      sectionId={`cg-${bot.id}-${connector.id}`}
      open={open}
      onToggle={onToggle}
      icon={<ConnectorIcon icon={connector.icon} host={connector.host} size={24} />}
      title={connector.name}
      badge={<ConnectionStatusBadge status={connector.status} />}
      summary={summary}
      action={
        // What needs attention stays in the header when the section is folded.
        needsConnect && (
          <Link
            href={`/kopplingar/${connector.id}`}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-[13px] font-medium text-accent-text hover:bg-surface-2"
            data-testid="connect-shortcut"
          >
            <Plug className="size-3.5" aria-hidden />
            {connector.status === "needs_auth" ? "Koppla om" : "Koppla"}
          </Link>
        )
      }
      data-testid="connector-group"
      data-connector-name={connector.name}
    >
      {needsConnect && (
        <p className="flex items-start gap-2 text-[13px] text-text-2">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-attention" aria-hidden />
          {connector.status === "needs_auth"
            ? (connector.statusMessage ?? "Ditt konto behöver loggas in igen.")
            : "Du har inte kopplat ditt konto än, så boten kan inte använda den."}
        </p>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor={accessId} className="sr-only">
          Åtkomst till {connector.name}
        </label>
        <Select
          id={accessId}
          className="h-9 w-auto max-w-full self-start pr-8 text-[13.5px]"
          value={choice}
          disabled={busy}
          onChange={(e) => void setAccess(e.target.value as AppAccessChoice)}
          data-testid="connector-access"
        >
          {APP_ACCESS_CHOICES.map((c) => (
            <option key={c} value={c}>
              {APP_ACCESS_LABELS[c]}
            </option>
          ))}
        </Select>
        <p className="text-xs text-text-3" data-testid="connector-access-help">
          {choice === "read_write" && bot.autonomy === "free" ? APP_ACCESS_FREE_NOTE : APP_ACCESS_HELP[choice]}
        </p>
      </div>
      <ErrorText error={error} />
      {access !== "off" && tools.some((t) => !t.reviewed && !t.forbidden) && <AppAcceptLabels appId={connector.appId} />}
      {access !== "off" &&
        (visible.length === 0 ? (
          <p className="pb-1.5 text-[13px] text-text-3">
            {query ? "Inga verktyg här matchar sökningen." : access === "read" ? "Inga godkända läsverktyg ännu." : "Kopplingen har inga verktyg ännu."}
          </p>
        ) : (
          <ul className="divide-y divide-line" aria-label={`Verktyg från ${connector.name}`}>
            {visible.map((t) => (
              <ToolItem key={t.name} bot={bot} tool={t} host={connector.host} />
            ))}
          </ul>
        ))}
      {hidden > 0 && (
        <p className="pb-1.5 text-xs text-text-3" data-testid="hidden-tools">
          {hidden === 1 ? "1 verktyg" : `${hidden} verktyg`} som skriver eller inte är godkända används inte med Bara läsa.
        </p>
      )}
    </ToolSection>
  );
}

/**
 * The browser's tools are set under Webbläsare. When they are not available to the bot (the hub's
 * BotTool.unavailableReason, e.g. the browser is off for it), one line says why, with a link there.
 */
function BrowserToolsNote({ tools, onOpenBrowser }: { tools: BotTool[]; onOpenBrowser?: () => void }) {
  const reason = tools.find((t) => isBrowserTool(t.name) && t.unavailableReason)?.unavailableReason;
  if (!reason) return null;
  return (
    <p className="flex items-start gap-2.5 rounded-xl border border-line bg-surface-2/50 px-3 py-2.5 text-[13px] text-text-2" data-testid="browser-tools-unavailable">
      <Globe className="mt-0.5 size-3.5 shrink-0 text-text-3" aria-hidden />
      <span>
        <span className="font-medium text-text">Webbläsaren:</span> {reason}{" "}
        {onOpenBrowser && (
          <button type="button" className="font-medium text-accent-text hover:underline" onClick={onOpenBrowser} data-testid="browser-tools-open-settings">
            Öppna Webbläsare
          </button>
        )}
      </span>
    </p>
  );
}

const BUILTIN = "builtin";

/** Which sections are open, per bot, for the browser tab's session (all folded at first). */
function useOpenSections(botId: string) {
  const key = `redaktionen:tools-open:${botId}`;
  const [open, setOpen] = useState<Record<string, boolean>>(() => {
    if (typeof window === "undefined") return {};
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? "{}") as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const save = (next: Record<string, boolean>) => {
    setOpen(next);
    try {
      sessionStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Private mode or full storage: open state just isn't remembered.
    }
  };
  return [open, save] as const;
}

/** Remount per bot (key={bot.id}): the open sections are remembered per bot. */
export function ToolsTab({ bot, onOpenBrowser }: { bot: Bot; onOpenBrowser?: () => void }) {
  const tools = useTools(bot.id);
  const [open, setOpen] = useOpenSections(bot.id);
  const [search, setSearch] = useState("");
  // While searching, sections with hits are open; one can still be folded until the search changes.
  const [foldedInSearch, setFoldedInSearch] = useState<Record<string, boolean>>({});
  if (tools.isPending) {
    return (
      <div className="flex justify-center py-6 text-text-3">
        <Spinner label="Laddar verktyg" />
      </div>
    );
  }
  if (tools.error) return <p role="alert" className="text-sm text-danger">{errorMessage(tools.error)}</p>;

  const q = search.trim().toLowerCase();
  const builtin = tools.data.tools.filter((t) => !isBrowserTool(t.name));
  const builtinHits = builtin.filter((t) => matchesTool(t, q));
  const groups = tools.data.connectors.filter(
    (g) => !q || (g.access !== "off" && listedTools(g).some((t) => matchesTool(t, q))),
  );
  const keys = [...(!q || builtinHits.length > 0 ? [BUILTIN] : []), ...groups.map((g) => g.connector.id)];
  const isOpen = (k: string) => (q ? !foldedInSearch[k] : !!open[k]);
  const toggle = (k: string) => (q ? setFoldedInSearch({ ...foldedInSearch, [k]: isOpen(k) }) : setOpen({ ...open, [k]: !open[k] }));
  const allOpen = keys.length > 0 && keys.every(isOpen);
  const setAll = (v: boolean) =>
    q
      ? setFoldedInSearch(Object.fromEntries(keys.map((k) => [k, !v])))
      : setOpen({ ...open, ...Object.fromEntries(keys.map((k) => [k, v])) });

  return (
    <div className="flex flex-col gap-2.5">
      {/* On top: with 30+ tools it was lost below the list. */}
      {tools.data.toolLoading && tools.data.connectors.length > 0 && <ToolLoadingSection bot={bot} loading={tools.data.toolLoading} />}
      <div className="flex items-center gap-3">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-text-3" aria-hidden />
          <TextInput
            type="search"
            aria-label="Sök verktyg"
            placeholder="Sök verktyg"
            className="pl-8 text-[13.5px]"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setFoldedInSearch({});
            }}
            data-testid="tool-search"
          />
        </div>
        {keys.length > 1 && (
          <button
            type="button"
            className="shrink-0 text-[13px] font-medium text-accent-text hover:underline"
            onClick={() => setAll(!allOpen)}
            data-testid="tool-sections-all"
          >
            {allOpen ? "Fäll ihop alla" : "Fäll ut alla"}
          </button>
        )}
      </div>
      {(!q || builtinHits.length > 0) && (
        <ToolSection
          sectionId={`builtin-${bot.id}`}
          open={isOpen(BUILTIN)}
          onToggle={() => toggle(BUILTIN)}
          icon={
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-line bg-surface-2">
              <Wrench className="size-3.5 text-text-2" aria-hidden />
            </span>
          }
          title="Inbyggda"
          summary={toolCountParts(builtin, bot)}
          data-testid="builtin-tools"
        >
          <p className="text-[13px] text-text-3">
            {bot.autonomy === "free"
              ? "I Kör fritt hoppar boten över steg som kräver godkännande, även när du har valt ”Fråga” för ett verktyg."
              : "Boten kan be om godkännande innan den skickar, betalar, signerar eller raderar något."}
          </p>
          <ul className="divide-y divide-line" aria-label="Inbyggda verktyg">
            {builtinHits.map((t) => (
              <ToolItem key={t.name} bot={bot} tool={t} />
            ))}
          </ul>
        </ToolSection>
      )}
      {!q && <BrowserToolsNote tools={tools.data.tools} onOpenBrowser={onOpenBrowser} />}
      {groups.map((g) => (
        <ConnectorGroup
          key={g.connector.id}
          bot={bot}
          group={g}
          query={q}
          open={isOpen(g.connector.id)}
          onToggle={() => toggle(g.connector.id)}
        />
      ))}
      {q && keys.length === 0 && (
        <p className="py-2 text-[13px] text-text-3" data-testid="tool-search-empty">
          Inga verktyg matchar ”{search.trim()}”.
        </p>
      )}
      {tools.data.connectors.length === 0 && (
        <p className="pt-1.5 text-[13px] text-text-3">
          Inga appar finns att koppla än. När en admin lägger till en koppling kan du ge boten åtkomst här.
        </p>
      )}
    </div>
  );
}

const LOADING_OPTIONS: { value: ToolLoading; label: string }[] = [
  { value: "auto", label: "Automatiskt" },
  { value: "all", label: "Alla verktyg" },
  { value: "search", label: "Vid behov (sökning)" },
];

function countTools(n: number): string {
  return n === 0 ? "inga verktyg" : n === 1 ? "1 verktyg" : `${n} verktyg`;
}

/** "Just nu: vid behov – 42 verktyg från kopplingar": what Automatiskt does right now. */
export function toolLoadingNow(l: BotToolLoading): string {
  const mode = l.effective === "search" ? "vid behov" : "alla verktyg";
  return `Just nu: ${mode} – ${countTools(l.connectorToolCount)} från kopplingar`;
}

/**
 * How the connector tools reach the model (M7 step B, Bot.toolLoading): every schema in every call, or
 * found with a search when needed. Only the delivery changes: which tools the bot may use, and what asks
 * first, stays the same. The hub decides Automatiskt (GET /bots/:id/tools → toolLoading.effective).
 */
function ToolLoadingSection({ bot, loading }: { bot: Bot; loading: BotToolLoading }) {
  const qc = useQueryClient();
  const update = useUpdateBot(bot.id);
  const [error, setError] = useState<string | null>(null);
  const setting = bot.toolLoading ?? loading.setting;
  const change = (next: ToolLoading) => {
    setError(null);
    update.mutate(
      { toolLoading: next },
      {
        onSuccess: () => void refresh(qc, { queryKey: qk.tools(bot.id) }),
        onError: (err) => setError(errorMessage(err)),
      },
    );
  };
  const detail =
    setting === "auto"
      ? `${toolLoadingNow(loading)}. Vid behov när boten har fler än ${loading.autoThresholdTools}.`
      : setting === "all"
        ? `Alla ${countTools(loading.connectorToolCount)} från kopplingarna skickas med i varje fråga.`
        : "Boten söker fram de verktyg den behöver i varje uppdrag.";
  return (
    <section className="flex flex-col gap-1.5 rounded-xl border border-line bg-surface-2/50 px-3 py-2.5" aria-labelledby={`tl-${bot.id}`} data-testid="tool-loading">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h3 id={`tl-${bot.id}`} className="text-[14px] font-semibold">
          Hur verktygen laddas
        </h3>
        <Segmented
          label="Hur verktygen laddas"
          value={setting}
          options={LOADING_OPTIONS}
          onChange={change}
          disabled={update.isPending}
          testId="tool-loading-choice"
          className="flex-wrap"
        />
      </div>
      <p className="text-xs text-text-2" data-testid="tool-loading-now" data-effective={loading.effective}>
        {detail}
      </p>
      <p className="text-xs text-text-3">Vid behov ger kortare och billigare frågor. Godkännanden gäller som vanligt.</p>
      <ErrorText error={error} />
    </section>
  );
}

/** Inställningar → Webbläsare: the switch, the allowed sites and the browser tools' rules. */
export function BrowserSettings({ bot }: { bot: Bot }) {
  const tools = useTools(bot.id);
  return (
    <BotBrowserSection
      bot={bot}
      tools={(tools.data?.tools ?? []).filter((t) => isBrowserTool(t.name))}
      renderTool={(t) => <ToolItem key={t.name} bot={bot} tool={t} />}
    />
  );
}
