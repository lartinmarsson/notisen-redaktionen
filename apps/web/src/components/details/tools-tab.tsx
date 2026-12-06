"use client";

import type {
  Bot,
  BotConnector,
  BotTool,
  BotToolsResponse,
  ConnectorAccess,
  ToolRule,
  UpdateToolRuleRequest,
} from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Lock, Plug } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import {
  ACCESS_LABELS,
  CATEGORY_LABELS,
  connectorToolName,
  RULE_LABELS,
  RULE_ORDER,
  isBrowserTool,
  toolDescription,
  toolName,
} from "@/lib/labels";
import { qk, useTools } from "@/lib/queries";
import { BotBrowserSection } from "../browser/bot-browser-section";
import { ConnectionStatusBadge } from "../connectors/connection-status";
import { ConnectorIcon } from "../connectors/connector-icon";
import { Badge } from "../ui/badge";
import { ErrorText, Select } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { useToast } from "../ui/toast";

function replaceTool(data: BotToolsResponse, tool: BotTool): BotToolsResponse {
  const swap = (list: BotTool[]) => list.map((t) => (t.name === tool.name ? tool : t));
  return {
    tools: swap(data.tools),
    connectors: data.connectors.map((c) => ({ ...c, tools: swap(c.tools) })),
  };
}

export function ToolItem({ bot, tool }: { bot: Bot; tool: BotTool }) {
  const qc = useQueryClient();
  const toast = useToast();
  const save = async (body: UpdateToolRuleRequest) => {
    try {
      const res = await api.updateTool(bot.id, tool.name, body);
      qc.setQueryData<BotToolsResponse>(qk.tools(bot.id), (old) => (old ? replaceTool(old, res.tool) : old));
    } catch (err) {
      toast.error(err);
    }
  };
  const fromConnector = tool.connectorId !== null;
  const name = fromConnector ? (tool.title ?? connectorToolName(tool.name)) : toolName(tool.name);
  const selectId = `rule-${tool.name}`;
  return (
    <li className="flex flex-col gap-2 py-3.5" data-testid="tool-item" data-tool={tool.name}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`text-[13.5px] font-semibold ${fromConnector ? "[overflow-wrap:anywhere]" : ""}`}>{name}</span>
            {fromConnector && tool.title && <code className="text-xs text-text-3">{connectorToolName(tool.name)}</code>}
            <Badge tone={tool.toolClass === "read" ? "neutral" : "accent"}>{tool.toolClass === "read" ? "Läs" : "Skriv"}</Badge>
            {!tool.reviewed && (
              <Badge tone="attention">
                Inte granskad
              </Badge>
            )}
            {tool.forbidden && (
              <Badge tone="danger">
                <Lock className="size-2.5" aria-hidden />
                Spärrad
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-[12.5px] leading-snug text-text-2 [overflow-wrap:anywhere]">
            {fromConnector ? tool.description : toolDescription(tool.name, tool.description)}
          </p>
          {tool.categories.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {tool.categories.map((c) => (
                <Badge key={c} tone="attention">
                  {CATEGORY_LABELS[c]}
                </Badge>
              ))}
            </div>
          )}
          {!tool.reviewed && !tool.forbidden && (
            <p className="mt-1.5 text-xs text-attention" data-testid="unreviewed-note">
              Inte granskad av admin – frågar alltid.
            </p>
          )}
        </div>
        <Switch
          label={`${name} på`}
          checked={tool.enabled && !tool.forbidden}
          disabled={tool.forbidden}
          onCheckedChange={(v) => void save({ enabled: v })}
        />
      </div>
      {tool.forbidden ? (
        <p className="text-xs text-text-3">Utförs aldrig, oavsett regel eller godkännande.</p>
      ) : (
        <div className="flex items-center gap-2">
          <label htmlFor={selectId} className="text-xs text-text-3">
            Regel
          </label>
          <Select
            id={selectId}
            className="h-8 max-w-[230px] text-[13px]"
            value={tool.rule}
            disabled={!tool.enabled}
            onChange={(e) => void save({ rule: e.target.value as ToolRule })}
            data-testid="tool-rule"
          >
            {RULE_ORDER.map((r) => (
              <option key={r} value={r}>
                {RULE_LABELS[r]}
              </option>
            ))}
          </Select>
          {tool.isDefaultRule && <span className="text-xs text-text-3">standard</span>}
        </div>
      )}
    </li>
  );
}

const ACCESS_OPTIONS: { value: ConnectorAccess; label: string }[] = (["off", "read", "read_write"] as const).map((v) => ({
  value: v,
  label: ACCESS_LABELS[v],
}));

const ACCESS_HELP: Record<ConnectorAccess, string> = {
  off: "Boten kan inte använda något härifrån.",
  read: "Boten får bara använda granskade läsverktyg.",
  read_write: "Boten får använda alla verktyg. Det som inte är granskat eller som skickar, betalar eller raderar frågar dig först.",
};

function ConnectorGroup({ bot, group }: { bot: Bot; group: BotConnector }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { connector, access, tools } = group;
  const connected = connector.status === "connected";
  // Under Läs only what the model is actually offered (reviewed read tools) is listed, plus
  // read tools the owner switched off or blocked here, so they can be switched back on.
  const visible =
    access === "read" && connected
      ? tools.filter((t) => t.offered || ((!t.enabled || t.rule === "block") && t.reviewed && t.toolClass === "read"))
      : tools;
  const hidden = tools.length - visible.length;

  const setAccess = async (next: ConnectorAccess) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.setBotConnectorAccess(bot.id, connector.id, next);
      qc.setQueryData<BotToolsResponse>(qk.tools(bot.id), (old) =>
        old ? { ...old, connectors: old.connectors.map((c) => (c.connector.id === connector.id ? res.connector : c)) } : old,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="flex flex-col gap-2.5 border-t border-line pt-4"
      data-testid="connector-group"
      data-connector-name={connector.name}
      aria-labelledby={`cg-${connector.id}`}
    >
      <div className="flex items-start gap-2.5">
        <ConnectorIcon icon={connector.icon} size={28} />
        <div className="min-w-0 flex-1">
          <h3 id={`cg-${connector.id}`} className="text-[14px] font-semibold">
            {connector.name}
          </h3>
          <div className="mt-1">
            <ConnectionStatusBadge status={connector.status} />
          </div>
        </div>
      </div>
      {!connected && connector.status !== "disabled" && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-text-2">
          <CircleAlert className="size-3.5 shrink-0 text-attention" aria-hidden />
          {connector.status === "needs_auth"
            ? (connector.statusMessage ?? "Ditt konto behöver loggas in igen.")
            : "Du har inte kopplat ditt konto än, så boten kan inte använda den."}
          <Link
            href={`/kopplingar#koppling-${connector.id}`}
            className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline"
            data-testid="connect-shortcut"
          >
            <Plug className="size-3" aria-hidden />
            {connector.status === "needs_auth" ? "Koppla om" : "Koppla"}
          </Link>
        </p>
      )}
      <div className="flex flex-col gap-1">
        <Segmented
          label={`Åtkomst till ${connector.name}`}
          value={access}
          options={ACCESS_OPTIONS}
          onChange={(v) => void setAccess(v)}
          disabled={busy}
          testId="connector-access"
          className="self-start"
        />
        <p className="text-xs text-text-3">{ACCESS_HELP[access]}</p>
      </div>
      <ErrorText error={error} />
      {access !== "off" &&
        (visible.length === 0 ? (
          <p className="text-[12.5px] text-text-3">
            {access === "read" ? "Inga granskade läsverktyg ännu." : "Kopplingen har inga verktyg ännu."}
          </p>
        ) : (
          <ul className="divide-y divide-line" aria-label={`Verktyg från ${connector.name}`}>
            {visible.map((t) => (
              <ToolItem key={t.name} bot={bot} tool={t} />
            ))}
          </ul>
        ))}
      {hidden > 0 && (
        <p className="text-xs text-text-3" data-testid="hidden-tools">
          {hidden === 1 ? "1 verktyg" : `${hidden} verktyg`} som skriver eller inte är granskade används inte med Läs.
        </p>
      )}
    </section>
  );
}

export function ToolsTab({ bot }: { bot: Bot }) {
  const tools = useTools(bot.id);
  if (tools.isPending) {
    return (
      <div className="flex justify-center py-6 text-text-3">
        <Spinner label="Laddar verktyg" />
      </div>
    );
  }
  if (tools.error) return <p role="alert" className="text-sm text-danger">{errorMessage(tools.error)}</p>;
  return (
    <div className="flex flex-col gap-4">
      <section aria-labelledby="builtin-tools" data-testid="builtin-tools">
        <h3 id="builtin-tools" className="text-[14px] font-semibold">
          Inbyggda
        </h3>
        <p className="mt-1 text-[12.5px] text-text-3">Det som skickar, betalar, signerar eller raderar frågar dig först.</p>
        <ul className="divide-y divide-line" aria-label="Inbyggda verktyg">
          {tools.data.tools
            .filter((t) => !isBrowserTool(t.name))
            .map((t) => (
              <ToolItem key={t.name} bot={bot} tool={t} />
            ))}
        </ul>
      </section>
      {tools.data.connectors.map((g) => (
        <ConnectorGroup key={g.connector.id} bot={bot} group={g} />
      ))}
      {tools.data.connectors.length === 0 && (
        <p className="border-t border-line pt-4 text-[12.5px] text-text-3">
          Inga appar finns att koppla än. När en admin lägger till en koppling kan du ge boten åtkomst här.
        </p>
      )}
    </div>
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
