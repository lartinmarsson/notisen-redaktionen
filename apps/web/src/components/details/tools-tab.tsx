"use client";

import type { Bot, BotTool, ToolRule, UpdateToolRuleRequest } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { api, errorMessage } from "@/lib/api";
import { CATEGORY_LABELS, RULE_LABELS, RULE_ORDER, toolDescription, toolName } from "@/lib/labels";
import { qk, useTools } from "@/lib/queries";
import { Badge } from "../ui/badge";
import { Select } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { useToast } from "../ui/toast";

function ToolItem({ bot, tool }: { bot: Bot; tool: BotTool }) {
  const qc = useQueryClient();
  const toast = useToast();
  const save = async (body: UpdateToolRuleRequest) => {
    try {
      const res = await api.updateTool(bot.id, tool.name, body);
      qc.setQueryData<{ tools: BotTool[] }>(qk.tools(bot.id), (old) =>
        old ? { tools: old.tools.map((t) => (t.name === tool.name ? res.tool : t)) } : old,
      );
    } catch (err) {
      toast.error(err);
    }
  };
  const selectId = `rule-${tool.name}`;
  return (
    <li className="flex flex-col gap-2 py-3.5" data-testid="tool-item" data-tool={tool.name}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13.5px] font-semibold">{toolName(tool.name)}</span>
            <Badge tone={tool.toolClass === "read" ? "neutral" : "accent"}>{tool.toolClass === "read" ? "Läs" : "Skriv"}</Badge>
            {tool.forbidden && (
              <Badge tone="danger">
                <Lock className="size-2.5" aria-hidden />
                Spärrad
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-[12.5px] leading-snug text-text-2">{toolDescription(tool.name, tool.description)}</p>
          {tool.categories.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {tool.categories.map((c) => (
                <Badge key={c} tone="attention">
                  {CATEGORY_LABELS[c]}
                </Badge>
              ))}
            </div>
          )}
        </div>
        <Switch
          label={`${toolName(tool.name)} på`}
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
    <div>
      <p className="text-[12.5px] leading-relaxed text-text-2">
        Läsverktyg körs direkt. Det som skickar, betalar, signerar eller raderar frågar dig först, om du inte ändrar regeln.
      </p>
      <ul className="divide-y divide-line" aria-label="Verktyg">
        {tools.data.map((t) => (
          <ToolItem key={t.name} bot={bot} tool={t} />
        ))}
      </ul>
    </div>
  );
}
