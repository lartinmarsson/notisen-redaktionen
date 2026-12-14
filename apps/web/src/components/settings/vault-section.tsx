"use client";

import type { Bot, VaultAccess, VaultLogin, VaultUsage } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, KeyRound, Plus, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { removeVaultLogin, upsertVaultLogin, useVault, useVaultUsage } from "@/lib/browser-queries";
import { formatWhen } from "@/lib/format";
import { useBots } from "@/lib/queries";
import { BotAvatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, TextInput } from "../ui/field";
import { RowMenu } from "../ui/row-menu";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";

const OUTCOME: Record<VaultUsage["outcome"], string> = {
  filled: "Fylldes i",
  denied: "Du nekade",
  refused: "Stoppades",
};

/**
 * The login form. The password field is write-only: it is never filled in from the hub (the hub
 * never returns it), it is emptied as soon as the form is sent, and editing leaves it empty unless
 * a new password is typed.
 */
function LoginForm({ login, onDone }: { login: VaultLogin | null; onDone: (saved: VaultLogin | null) => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(login?.title ?? "");
  const [site, setSite] = useState(login?.site ?? "");
  const [username, setUsername] = useState(login?.username ?? "");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = title.trim() && site.trim() && username && (login !== null || password);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    const secret = password;
    // Not kept in the form once it is on its way.
    setPassword("");
    try {
      const res = login
        ? await api.updateVaultLogin(login.id, {
            ...(title.trim() !== login.title ? { title: title.trim() } : {}),
            ...(site.trim().toLowerCase() !== login.site ? { site: site.trim() } : {}),
            ...(username !== login.username ? { username } : {}),
            ...(secret ? { password: secret } : {}),
          })
        : await api.createVaultLogin({ title: title.trim(), site: site.trim(), username, password: secret });
      upsertVaultLogin(qc, res.login);
      onDone(res.login);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} data-testid="vault-login-form" autoComplete="off">
      <Field label="Namn" htmlFor="vault-title" hint="Så att du känner igen den, t.ex. Intranätet.">
        <TextInput id="vault-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoComplete="off" data-testid="vault-title" />
      </Field>
      <Field label="Sajt" htmlFor="vault-site" hint="Domänen, t.ex. intranet.exempel.se. Gäller också dess underdomäner.">
        <TextInput
          id="vault-site"
          value={site}
          onChange={(e) => setSite(e.target.value)}
          placeholder="intranet.exempel.se"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          data-testid="vault-site"
        />
      </Field>
      <Field label="Användarnamn" htmlFor="vault-username">
        <TextInput
          id="vault-username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          data-testid="vault-username"
        />
      </Field>
      <Field
        label={login ? "Nytt lösenord" : "Lösenord"}
        htmlFor="vault-password"
        hint={
          login
            ? "Lämna tomt för att behålla det sparade. Det sparade lösenordet visas aldrig."
            : "Visas aldrig igen, inte för dig och inte för boten. Hubben fyller i det direkt på sidan."
        }
      >
        <TextInput
          id="vault-password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          data-testid="vault-password"
        />
      </Field>
      <ErrorText error={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={() => onDone(null)}>
          Avbryt
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !ready} data-testid="vault-save">
          {login ? "Spara" : "Lägg till"}
        </Button>
      </div>
    </form>
  );
}

/** A-02: which of my bots may use the login, and whether each use asks me first. */
function Access({ login, bots }: { login: VaultLogin; bots: Bot[] }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (access: VaultAccess[]) => {
    setBusy(true);
    setError(null);
    try {
      upsertVaultLogin(qc, (await api.setVaultAccess(login.id, access)).login);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const of = (botId: string) => login.access.find((a) => a.botId === botId);
  const rest = (botId: string) => login.access.filter((a) => a.botId !== botId);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">Vilka bots får använda den</p>
      {bots.length === 0 ? (
        <p className="text-[13.5px] text-text-3">Du har inga bots.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
          {bots.map((b) => {
            const a = of(b.id);
            return (
              <li key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2" data-testid="vault-access" data-bot-id={b.id}>
                <span className="flex min-w-0 flex-1 items-center gap-2 text-[13.5px] font-medium">
                  <BotAvatar avatar={b.avatar} size={20} />
                  <span className="truncate">{b.name}</span>
                </span>
                {a && (
                  <label className="flex items-center gap-2 text-[13px] text-text-2">
                    <Switch
                      checked={a.requireApproval}
                      disabled={busy}
                      label={`Fråga varje gång ${b.name} vill använda den`}
                      onCheckedChange={(v) => void save([...rest(b.id), { botId: b.id, requireApproval: v }])}
                    />
                    <span data-testid="vault-access-ask">Fråga varje gång</span>
                  </label>
                )}
                <label className="flex items-center gap-2 text-[13px] text-text-2">
                  <Switch
                    checked={a !== undefined}
                    disabled={busy}
                    label={`${b.name} får använda den`}
                    onCheckedChange={(v) => void save(v ? [...rest(b.id), { botId: b.id, requireApproval: true }] : rest(b.id))}
                  />
                  <span data-testid="vault-access-toggle">Får använda</span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <ErrorText error={error} />
      <p className="text-[12.5px] text-text-3">
        Med Fråga varje gång får du ett kort med inloggningens namn och användarnamn innan boten fyller i. Boten ser aldrig lösenordet.
      </p>
    </div>
  );
}

/** A-04: every use of the login, newest first. */
function Usage({ login, bots }: { login: VaultLogin; bots: Bot[] }) {
  const usage = useVaultUsage(login.id, true);
  const name = (id: string | null) => (id ? (bots.find((b) => b.id === id)?.name ?? "En bot") : "—");
  return (
    <div className="flex flex-col gap-2" data-testid="vault-usage">
      <p className="text-[12.5px] font-semibold tracking-wide text-text-3 uppercase">Användning</p>
      {usage.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : usage.error ? (
        <ErrorText error={errorMessage(usage.error)} />
      ) : usage.data.length === 0 ? (
        <p className="text-[13.5px] text-text-3" data-testid="vault-usage-empty">
          Ingen bot har använt den än.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line text-[13.5px]">
          {usage.data.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5" data-testid="vault-usage-row" data-outcome={u.outcome}>
              <span className={`font-medium ${u.outcome === "filled" ? "text-ok" : "text-text-2"}`}>{OUTCOME[u.outcome]}</span>
              <span>{name(u.botId)}</span>
              <span className="text-text-3">{u.domain}</span>
              <span className="ml-auto text-[12.5px] text-text-3 tabular">{formatWhen(u.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function LoginRow({ login, bots, onEdit }: { login: VaultLogin; bots: Bot[]; onEdit: () => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allowed = login.access.filter((a) => bots.some((b) => b.id === a.botId)).length;
  const remove = async () => {
    setError(null);
    try {
      await api.deleteVaultLogin(login.id);
      removeVaultLogin(qc, login.id);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <li className="group" data-testid="vault-login" data-login-id={login.id} data-open={open || undefined}>
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          data-testid="vault-login-toggle"
        >
          <KeyRound className="size-4 shrink-0 text-text-3" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-medium" data-testid="vault-login-title">
              {login.title}
            </span>
            <span className="block truncate text-[12.5px] text-text-3">
              <span data-testid="vault-login-site">{login.site}</span> · <span data-testid="vault-login-username">{login.username}</span>
            </span>
          </span>
          <span className="shrink-0 text-[12.5px] text-text-3" data-testid="vault-login-access-summary">
            {allowed === 0 ? "Ingen bot" : allowed === 1 ? "1 bot" : `${allowed} bots`}
          </span>
          <ChevronDown className={`size-4 shrink-0 text-text-3 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
        </button>
        <RowMenu
          label={`Mer för ${login.title}`}
          alwaysVisible
          items={[
            { key: "edit", label: "Ändra", onSelect: onEdit },
            {
              key: "delete",
              label: "Ta bort",
              separatorBefore: true,
              onSelect: () => void remove(),
              confirm: {
                title: `Ta bort ${login.title}?`,
                text: "Inloggningen tas bort ur valvet och ingen bot kan använda den längre. Användningsloggen finns kvar i händelseloggen.",
                action: "Ta bort",
              },
            },
          ]}
        />
      </div>
      <ErrorText error={error} />
      {open && (
        <div className="flex flex-col gap-4 border-t border-line bg-surface-2/50 px-3 py-3">
          <Access login={login} bots={bots} />
          <Usage login={login} bots={bots} />
        </div>
      )}
    </li>
  );
}

/** Valv (A-01–A-05): logins my bots may fill in on sites, without ever seeing the password. */
export function VaultSection() {
  const vault = useVault();
  const bots = useBots();
  const own = (bots.data ?? []).filter((b) => !b.archived);
  const [editing, setEditing] = useState<VaultLogin | "new" | null>(null);

  return (
    <div className="flex flex-col gap-5" data-testid="vault-section">
      <p className="text-[13.5px] text-text-2">
        Inloggningar som dina bots får fylla i på sajter. Boten ser aldrig lösenordet: hubben skriver det direkt i sidans fält. Bara
        användarnamn och lösenord, aldrig kortnummer eller BankID.
      </p>
      {vault.isPending ? (
        <Spinner className="size-4 text-text-3" label="Laddar" />
      ) : vault.error ? (
        <ErrorText error={errorMessage(vault.error)} />
      ) : (
        <>
          <div className="flex flex-col gap-2" data-testid="vault-provider">
            <p className="text-[13.5px]">
              <span className="text-text-3">Valv: </span>
              <span className="font-medium" data-testid="vault-provider-label">
                {vault.data.provider.label}
              </span>
            </p>
            {vault.data.provider.development && (
              <p
                className="flex items-start gap-2 rounded-lg border border-attention-line/60 bg-attention-soft px-3 py-2 text-[13px] text-attention"
                data-testid="vault-dev-notice"
              >
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>
                  Utvecklingsvalvet: lösenorden ligger krypterade i hubbens databas. Det är ingen riktig lösenordshanterare – den som har
                  databasen och hubbens nyckel kan läsa dem. Spara inga viktiga lösenord här.
                </span>
              </p>
            )}
          </div>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[14.5px] font-semibold">Inloggningar</h3>
            <Button variant="primary" onClick={() => setEditing("new")} data-testid="vault-add">
              <Plus className="size-4" aria-hidden />
              Lägg till inloggning
            </Button>
          </div>
          {vault.data.logins.length === 0 ? (
            <p className="text-[13.5px] text-text-3" data-testid="vault-empty">
              Inga inloggningar än.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-line rounded-lg border border-line" aria-label="Inloggningar i valvet">
              {[...vault.data.logins]
                .sort((a, b) => a.title.localeCompare(b.title, "sv"))
                .map((l) => (
                  <LoginRow key={l.id} login={l} bots={own} onEdit={() => setEditing(l)} />
                ))}
            </ul>
          )}
        </>
      )}
      {editing !== null && (
        <Dialog
          open
          onOpenChange={(o) => !o && setEditing(null)}
          title={editing === "new" ? "Lägg till inloggning" : `Ändra ${editing.title}`}
          description="Lösenordet sparas krypterat och visas aldrig igen."
        >
          <LoginForm login={editing === "new" ? null : editing} onDone={() => setEditing(null)} />
        </Dialog>
      )}
    </div>
  );
}
