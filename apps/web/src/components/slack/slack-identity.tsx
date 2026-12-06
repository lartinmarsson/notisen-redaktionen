"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { useUsers } from "@/lib/queries";
import { setMySlack, useMySlack } from "@/lib/slack-queries";
import { Button } from "../ui/button";
import { ErrorText, Select, TextInput } from "../ui/field";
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
 * Personer → Slack-id för personer: set a colleague's member id when their bots' apps cannot match by
 * e-mail. The hub does not list the ids it has, so this only sets (or clears) one.
 */
export function AdminSlackIds() {
  const users = useUsers();
  const [userId, setUserId] = useState("");
  const [memberId, setMemberId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const list = users.data ?? [];
  const save = async (clear: boolean) => {
    if (!userId) return setError("Välj en person.");
    const next = clear ? null : memberId.trim();
    if (!clear && !next) return setError("Ange ett Slack-medlems-id.");
    const problem = next ? memberIdError(next) : null;
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await api.admin.setUserSlack(userId, next);
      const name = list.find((u) => u.id === userId)?.name ?? "personen";
      setDone(next ? `Sparat för ${name}.` : `Slack-id borttaget för ${name}.`);
      setMemberId("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="flex flex-col gap-2" data-testid="admin-slack-ids" aria-labelledby="admin-slack-ids-title">
      <h3 id="admin-slack-ids-title" className="text-[14px] font-semibold">
        Slack-id för personer
      </h3>
      <p className="text-[12.5px] text-text-3">
        För den vars bots inte kan känna igen hen på e-post. {HOW_TO} Befintliga id visas inte här.
      </p>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        <label htmlFor="admin-slack-user" className="sr-only">
          Person
        </label>
        <Select
          id="admin-slack-user"
          className="w-auto min-w-52"
          value={userId}
          onChange={(e) => {
            setUserId(e.target.value);
            setDone(null);
          }}
          data-testid="admin-slack-user"
        >
          <option value="">Välj person</option>
          {list.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name} ({u.email})
            </option>
          ))}
        </Select>
        <label htmlFor="admin-slack-member" className="sr-only">
          Slack-medlems-id
        </label>
        <TextInput
          id="admin-slack-member"
          className="w-40"
          value={memberId}
          onChange={(e) => setMemberId(e.target.value.toUpperCase())}
          placeholder="U0123ABCD"
          spellCheck={false}
          autoComplete="off"
          maxLength={32}
          data-testid="admin-slack-member"
        />
        <Button type="submit" size="sm" disabled={busy} data-testid="admin-slack-save">
          Spara
        </Button>
        <Button size="sm" variant="ghost" disabled={busy || !userId} onClick={() => void save(true)} data-testid="admin-slack-clear">
          Ta bort id
        </Button>
      </form>
      <ErrorText error={error} />
      {done && (
        <p role="status" className="text-xs text-text-3" data-testid="admin-slack-done">
          {done}
        </p>
      )}
    </section>
  );
}
