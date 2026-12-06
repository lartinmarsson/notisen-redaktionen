"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { setMySlack, useMySlack } from "@/lib/slack-queries";
import { Button } from "../ui/button";
import { ErrorText, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";

const MEMBER_ID = /^[UW][A-Z0-9]{2,30}$/;

function memberIdError(v: string): string | null {
  const t = v.trim();
  if (!t) return null;
  return MEMBER_ID.test(t) ? null : "Ett Slack-medlems-id ser ut som U0123ABCD.";
}

const HOW_TO = "I Slack: din profilbild → Profil → ⋮ → Kopiera medlems-id.";

/** Allmänt → Ditt Slack-id: how the bots know it is you who writes in Slack. */
export function MySlackIdSection() {
  const qc = useQueryClient();
  const identity = useMySlack();
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (identity.isPending) return <Spinner className="size-4 text-text-3" label="Laddar" />;
  if (identity.error) return <ErrorText error={errorMessage(identity.error)} />;
  const current = identity.data.slackMemberId;
  const value = draft ?? current ?? "";
  const save = async (next: string | null) => {
    const problem = next ? memberIdError(next) : null;
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      setMySlack(qc, (await api.setMySlack(next)).identity);
      setDraft(null);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const dirty = value.trim() !== (current ?? "");
  return (
    <section className="flex flex-col gap-1.5" data-testid="my-slack-id" aria-labelledby="my-slack-id-title">
      <h3 id="my-slack-id-title" className="text-[13.5px] font-semibold">
        Ditt Slack-id
      </h3>
      <p className="text-[12.5px] text-text-3">
        Behövs bara om en bots Slack-app inte får läsa e-postadresser; annars känns du igen på e-post. {HOW_TO}
      </p>
      <form
        className="flex max-w-md flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save(value.trim() || null);
        }}
      >
        <label htmlFor="my-slack-id-input" className="sr-only">
          Ditt Slack-medlems-id
        </label>
        <TextInput
          id="my-slack-id-input"
          className="w-44"
          value={value}
          onChange={(e) => {
            setDraft(e.target.value.toUpperCase());
            setSaved(false);
          }}
          placeholder="U0123ABCD"
          spellCheck={false}
          autoComplete="off"
          maxLength={32}
          data-testid="my-slack-id-input"
        />
        <Button type="submit" size="sm" disabled={busy || !dirty} data-testid="my-slack-id-save">
          Spara
        </Button>
        {current && !dirty && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)} data-testid="my-slack-id-clear">
            Ta bort
          </Button>
        )}
      </form>
      <ErrorText error={error ?? memberIdError(value)} />
      {saved && !error && (
        <p role="status" className="text-xs text-text-3" data-testid="my-slack-id-saved">
          Sparat
        </p>
      )}
    </section>
  );
}

/**
 * Personer → a person's Slack-id (admin): for someone whose bots' Slack apps cannot match them by
 * e-mail. The value comes with the person (`AdminUser.slackMemberId`); saving answers with the new one.
 */
export function PersonSlackId({
  userId,
  current,
  onSaved,
}: {
  userId: string;
  current: string | null;
  onSaved: (slackMemberId: string | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const value = draft ?? current ?? "";
  const dirty = value.trim() !== (current ?? "");
  const inputId = `person-${userId}-slack`;
  const save = async (next: string | null) => {
    const problem = next ? memberIdError(next) : null;
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await api.admin.setUserSlack(userId, next);
      onSaved(res.identity.slackMemberId);
      setDraft(null);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-1.5" data-testid="person-slack">
      <label htmlFor={inputId} className="text-[13px] font-medium">
        Slack-id
      </label>
      <div className="flex items-center gap-2">
        <TextInput
          id={inputId}
          className="min-w-0 flex-1 sm:w-44 sm:flex-none"
          value={value}
          onChange={(e) => {
            setDraft(e.target.value.toUpperCase());
            setSaved(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (dirty) void save(value.trim() || null);
            }
          }}
          placeholder="U0123ABCD"
          spellCheck={false}
          autoComplete="off"
          maxLength={32}
          data-testid="person-slack-input"
        />
        <Button size="sm" disabled={busy || !dirty} onClick={() => void save(value.trim() || null)} className="shrink-0" data-testid="person-slack-save">
          Spara Slack-id
        </Button>
        {current && !dirty && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(null)} className="shrink-0" data-testid="person-slack-clear">
            Ta bort
          </Button>
        )}
        {saved && !error && !dirty && (
          <span role="status" className="shrink-0 text-xs text-text-3" data-testid="person-slack-saved">
            Sparat
          </span>
        )}
      </div>
      <p className="text-xs text-text-3">Behövs bara om personens bots inte känner igen hen på e-post i Slack. {HOW_TO}</p>
      <ErrorText error={error ?? memberIdError(value)} />
    </div>
  );
}
