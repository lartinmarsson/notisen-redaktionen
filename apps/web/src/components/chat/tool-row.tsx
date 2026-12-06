"use client";

import type { ToolCall, ToolCallErrorCode } from "@redaktionen/shared";
import { Ban, Check, ChevronRight, CircleAlert, Plug, RefreshCw, Search, Wrench } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { formatDuration } from "@/lib/format";
import { browserErrorHint, displayToolName, OUTCOME_LABELS, TOOL_ERROR_LABELS } from "@/lib/labels";
import { findBotTool, useTools } from "@/lib/queries";
import { Spinner } from "../ui/spinner";
import { ArgumentsView } from "./arguments-view";
import { CodeRun } from "./code-run";

function OutcomeIcon({ outcome }: { outcome: ToolCall["outcome"] }) {
  switch (outcome) {
    case "running":
    case "pending_approval":
      return <Spinner className="size-3.5 text-accent" />;
    case "ok":
      return <Check className="size-3.5 text-ok" aria-hidden />;
    case "error":
      return <CircleAlert className="size-3.5 text-danger" aria-hidden />;
    default:
      return <Ban className="size-3.5 text-text-3" aria-hidden />;
  }
}

function preview(t: ToolCall): string {
  if (t.tool === "run_code") return "";
  const a = t.arguments;
  const v = a.url ?? a.path ?? a.to ?? a.text ?? Object.values(a).find((x) => typeof x === "string") ?? null;
  return typeof v === "string" ? v : "";
}

/** What the owner can do about a connector call that could not run, from its error code. */
function ConnectorAction({ code, connectorId, connectorName }: { code: ToolCallErrorCode | null; connectorId: string; connectorName: string }) {
  const href = `/kopplingar#koppling-${connectorId}`;
  const link = (label: string, icon: React.ReactNode) => (
    <Link
      href={href}
      data-testid="tool-row-action"
      data-code={code ?? undefined}
      className="mt-1 ml-6 inline-flex h-8 items-center gap-1.5 rounded-lg border border-attention-line bg-attention-soft px-3 text-[13px] font-medium text-attention hover:opacity-90"
    >
      {icon}
      {label}
    </Link>
  );
  switch (code) {
    case "connector_needs_auth":
      return link(`Logga in igen hos ${connectorName}`, <RefreshCw className="size-3.5" aria-hidden />);
    case "connector_not_connected":
      return link(`Koppla ${connectorName}`, <Plug className="size-3.5" aria-hidden />);
    case "connector_disabled":
      return (
        <p className="mt-0.5 ml-6 text-xs text-text-3" data-testid="tool-row-action" data-code={code}>
          En admin har stängt av {connectorName}. Fråga en admin om den behövs.
        </p>
      );
    default:
      return null;
  }
}

/** Compact inline row for a tool the bot used; expands to arguments and outcome. */
export function ToolRow({ toolCall }: { toolCall: ToolCall }) {
  return toolCall.tool === "search_tools" ? <SearchToolsRow toolCall={toolCall} /> : <CallRow toolCall={toolCall} />;
}

type SearchHit = { name: string; connectorName: string | null; title: string | null };

/**
 * The hits of a search_tools call, once the hub sends them (planned: ToolCall.search = {hits: [{name,
 * connectorName, title}]}; not in the contract yet). Read defensively: anything else means "not sent", and
 * then no count is shown.
 */
function searchHits(toolCall: ToolCall): SearchHit[] | null {
  const search: unknown = (toolCall as ToolCall & { search?: unknown }).search;
  if (typeof search !== "object" || search === null || !("hits" in search) || !Array.isArray(search.hits)) return null;
  const hits: SearchHit[] = [];
  for (const h of search.hits as unknown[]) {
    if (typeof h !== "object" || h === null || !("name" in h) || typeof h.name !== "string") return null;
    const connectorName = "connectorName" in h && typeof h.connectorName === "string" ? h.connectorName : null;
    const title = "title" in h && typeof h.title === "string" ? h.title : null;
    hits.push({ name: h.name, connectorName, title });
  }
  return hits;
}

/**
 * search_tools (M7 step B): the bot looked for connector tools to load. One quiet line with what it
 * searched for; expands to what that means, and to the tools found when the hub sends them.
 */
function SearchToolsRow({ toolCall }: { toolCall: ToolCall }) {
  const [open, setOpen] = useState(false);
  const query = typeof toolCall.arguments.query === "string" ? toolCall.arguments.query : "";
  const connector = typeof toolCall.arguments.connector === "string" ? toolCall.arguments.connector : "";
  const failed = toolCall.outcome === "error" || toolCall.outcome === "refused";
  const running = toolCall.outcome === "running";
  const hits = searchHits(toolCall);
  return (
    <div className="pl-9" data-testid="tool-row" data-tool={toolCall.tool} data-outcome={toolCall.outcome} data-error-code={toolCall.errorCode ?? undefined}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group flex max-w-full items-center gap-2 rounded-md py-1 pr-2 pl-1 text-left text-[12.5px] text-text-3 hover:bg-surface-2"
        data-testid="tool-search-row"
      >
        <ChevronRight className={`size-3 shrink-0 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        <Search className="size-3 shrink-0" aria-hidden />
        <span className="min-w-0 truncate">
          {running ? "Söker bland verktygen" : "Sökte bland verktygen"}
          {query && (
            <>
              : <span className="text-text-2" data-testid="tool-search-query">”{query}”</span>
            </>
          )}
          {connector && ` i ${connector}`}
          {hits && !failed && (
            <span data-testid="tool-search-count"> · {hits.length === 0 ? "inga träffar" : hits.length === 1 ? "1 träff" : `${hits.length} träffar`}</span>
          )}
        </span>
        {running ? <Spinner className="size-3.5 shrink-0 text-accent" /> : failed && <CircleAlert className="size-3.5 shrink-0 text-danger" aria-hidden />}
      </button>
      {failed && toolCall.error && (
        <p className="ml-6 text-[12.5px] text-danger [overflow-wrap:anywhere]" data-testid="tool-row-error">
          {(toolCall.errorCode && TOOL_ERROR_LABELS[toolCall.errorCode]) ?? toolCall.error}
        </p>
      )}
      {open && (
        <div className="mt-0.5 mb-1 ml-6 flex max-w-prose flex-col gap-1 text-xs text-text-3" data-testid="tool-search-detail">
          {hits && hits.length > 0 && (
            <ul className="flex flex-col gap-0.5 text-text-2" data-testid="tool-search-hits">
              {hits.map((h) => (
                <li key={h.name}>{displayToolName(h.name, h.connectorName, h.title)}</li>
              ))}
            </ul>
          )}
          <p>
            Boten laddar kopplingarnas verktyg vid behov. Det den hittar kan den använda resten av uppdraget, med samma regler och
            godkännanden som vanligt.
          </p>
        </div>
      )}
    </div>
  );
}

function CallRow({ toolCall }: { toolCall: ToolCall }) {
  const [open, setOpen] = useState(false);
  const tools = useTools(toolCall.botId);
  const connectorName = toolCall.connectorId ? (toolCall.connectorName ?? "App") : null;
  const name = displayToolName(toolCall.tool, connectorName, findBotTool(tools.data, toolCall.tool)?.title);
  const p = preview(toolCall);
  const failed = toolCall.outcome === "error" || toolCall.outcome === "refused";
  const isCode = toolCall.tool === "run_code";
  return (
    <div
      className="pl-9"
      data-testid="tool-row"
      data-tool={toolCall.tool}
      data-outcome={toolCall.outcome}
      data-error-code={toolCall.errorCode ?? undefined}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group flex max-w-full items-center gap-2 rounded-md py-1 pr-2 pl-1 text-[12.5px] text-text-2 hover:bg-surface-2"
      >
        <ChevronRight className={`size-3 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
        <Wrench className="size-3 shrink-0 text-text-3" aria-hidden />
        <span className="font-medium whitespace-nowrap text-text" data-testid="tool-row-name">
          {name}
        </span>
        {p && <span className="min-w-0 truncate text-text-3">{p}</span>}
        <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
          <OutcomeIcon outcome={toolCall.outcome} />
          <span className={failed ? "text-danger" : ""}>{OUTCOME_LABELS[toolCall.outcome]}</span>
        </span>
        {toolCall.durationMs !== null && <span className="tabular shrink-0 text-text-3">{formatDuration(toolCall.durationMs)}</span>}
      </button>
      {isCode && (
        <div className="mt-0.5 mb-1 ml-6 rounded-lg border border-line bg-surface px-3 py-2">
          <CodeRun toolCall={toolCall} />
        </div>
      )}
      {failed && toolCall.error && !open && !isCode && (
        <p className="ml-6 text-[12.5px] text-danger [overflow-wrap:anywhere]" data-testid="tool-row-error">
          {(toolCall.errorCode && TOOL_ERROR_LABELS[toolCall.errorCode]) ?? toolCall.error}
        </p>
      )}
      {failed && browserErrorHint(toolCall.errorCode) && (
        <p className="ml-6 text-xs text-text-3" data-testid="tool-row-hint">
          {browserErrorHint(toolCall.errorCode)}
        </p>
      )}
      {failed && toolCall.connectorId && connectorName && (
        <ConnectorAction code={toolCall.errorCode} connectorId={toolCall.connectorId} connectorName={connectorName} />
      )}
      {open && (
        <div className="mt-1 mb-2 ml-6 flex flex-col gap-2 rounded-lg border border-line bg-surface px-3 py-2.5">
          {!isCode && <ArgumentsView args={toolCall.arguments} />}
          {toolCall.error && !isCode && (
            <p className="text-[13px] text-danger [overflow-wrap:anywhere]">
              <span className="font-medium">Fel: </span>
              {toolCall.error}
            </p>
          )}
          <p className="text-xs text-text-3">
            {toolCall.toolClass === "read" ? "Läser" : "Skriver"}
            {connectorName ? ` · via ${connectorName}` : ""} · verktyg <code>{toolCall.tool}</code>
          </p>
        </div>
      )}
    </div>
  );
}
