"use client";

import { useState } from "react";
import { errorMessage } from "@/lib/api";
import { slackUsable, useSlackConnection } from "@/lib/slack-queries";
import { Button } from "../ui/button";
import { ErrorText } from "../ui/field";
import { SlackChannelField, slackChannelError } from "./slack-channel-field";

/**
 * A webhook's or a board watch's Slack channel (X-08): shown, and changed in place. Offered when
 * the bot has a Slack app, or when a channel is already set.
 */
export function SlackChannelSetting({
  botId,
  botName,
  value,
  onSave,
}: {
  botId: string;
  botName: string;
  value: string | null;
  onSave: (channelId: string | null) => Promise<void>;
}) {
  const connection = useSlackConnection(botId);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!value && !slackUsable(connection.data)) return null;
  const save = async () => {
    const problem = slackChannelError(draft, false);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      await onSave(draft.trim() || null);
      setEditing(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  if (!editing) {
    return (
      <div className="flex flex-wrap items-baseline gap-x-2 text-[13px]" data-testid="detail-slack">
        <span className="text-text-3">Även i Slack:</span>
        <span data-testid="detail-slack-channel">{value ?? "Nej, bara i botens tråd"}</span>
        <button
          type="button"
          className="text-[12.5px] font-medium text-accent-text hover:underline"
          onClick={() => {
            setDraft(value ?? "");
            setEditing(true);
          }}
          data-testid="detail-slack-change"
        >
          {value ? "Ändra" : "Välj kanal"}
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line p-3" data-testid="detail-slack-form">
      <SlackChannelField id="detail-slack-channel-input" value={draft} onChange={setDraft} botName={botName} optional />
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void save()} data-testid="detail-slack-save">
          Spara
        </Button>
        <Button size="sm" disabled={busy} onClick={() => setEditing(false)}>
          Avbryt
        </Button>
      </div>
    </div>
  );
}
