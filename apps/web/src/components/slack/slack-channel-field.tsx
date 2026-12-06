"use client";

import { Field, TextInput } from "../ui/field";

const CHANNEL_ID = /^[CG][A-Z0-9]{2,30}$/;

/** Empty, or a channel id as the hub takes it ("C0123ABCD"). */
export function slackChannelError(value: string, required: boolean): string | null {
  const v = value.trim();
  if (!v) return required ? "Ange kanalens id." : null;
  return CHANNEL_ID.test(v) ? null : "Ett Slack-kanal-id ser ut som C0123ABCD.";
}

/**
 * The Slack channel an answer is also posted in (X-08). The bot must be invited to the channel.
 * How to copy the id is said once, short.
 */
export function SlackChannelField({
  id,
  value,
  onChange,
  botName,
  optional = false,
  testId = "slack-channel-id",
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  botName: string;
  optional?: boolean;
  testId?: string;
}) {
  const error = value.trim() ? slackChannelError(value, false) : null;
  return (
    <Field
      label={optional ? "Slack-kanal (valfritt)" : "Slack-kanal"}
      htmlFor={id}
      hint={`Kanalens id, t.ex. C0123ABCD: klicka på kanalens namn i Slack och kopiera id:t längst ner. Bjud in ${botName} i kanalen.${optional ? " Tomt: bara i botens tråd." : ""}`}
      error={error}
    >
      <TextInput
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value.toUpperCase())}
        placeholder="C0123ABCD"
        spellCheck={false}
        autoComplete="off"
        maxLength={32}
        data-testid={testId}
      />
    </Field>
  );
}
