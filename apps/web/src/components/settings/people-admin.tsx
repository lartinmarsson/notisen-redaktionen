"use client";

import type { AdminUser, Role } from "@redaktionen/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, UserPlus } from "lucide-react";
import { createContext, useContext, useMemo, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { formatFull, formatRelative, formatWhen } from "@/lib/format";
import { qk, storeAdminUser, useAuthMode } from "@/lib/queries";
import { PersonSlackId } from "../slack/slack-identity";
import { useShell } from "../shell/shell-context";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, Select, TextInput } from "../ui/field";
import { Spinner } from "../ui/spinner";
import { AccountEvents } from "./account-events";
import { AfterDeactivate, PersonBots, TransferBots } from "./person-bots";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ROLE_LABELS: Record<Role, string> = { admin: "Admin", member: "Medlem" };

function byName(a: AdminUser, b: AdminUser): number {
  return a.name.localeCompare(b.name, "sv");
}

/** Puts a changed person into the admin list, and refreshes what depends on people. */
/**
 * The hub's 409s for people (M7 step B) in plain Swedish; a taken e-mail belongs on the e-mail field.
 * Anything else falls back to the hub's own (Swedish) message.
 */
function personError(err: unknown): { email: string | null; form: string | null } {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "user_email_taken":
        return { email: "En annan person har redan den här e-postadressen.", form: null };
      case "user_self_deactivate":
        return { email: null, form: "Du kan inte stänga av dig själv. Be en annan admin göra det." };
      case "user_self_demote":
        return { email: null, form: "Du kan inte ta bort din egen admin-behörighet. Be en annan admin göra det." };
      case "user_last_admin":
        return { email: null, form: "Det måste finnas minst en aktiv admin. Gör någon annan till admin först." };
    }
  }
  return { email: null, form: errorMessage(err) };
}

function validate(name: string, email: string): string | null {
  if (!name.trim()) return "Skriv personens namn.";
  if (!EMAIL.test(email.trim())) return "Ange en giltig e-postadress.";
  return null;
}

/** Inställningar → Personer (admins): who may sign in, their role, and switching people off and on. */
export function PeopleSection() {
  const { me } = useShell();
  const authMode = useAuthMode();
  const users = useQuery({ queryKey: qk.admin.users, queryFn: api.admin.users });
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());
  const [offerFor, setOfferFor] = useState<AdminUser | null>(null);
  const [transferFor, setTransferFor] = useState<AdminUser | null>(null);
  const actions = useMemo<TeamActions>(
    () => ({
      openIds,
      setOpen: (id, o) =>
        setOpenIds((old) => {
          const next = new Set(old);
          if (o) next.add(id);
          else next.delete(id);
          return next;
        }),
      offer: (u) => setOfferFor(u),
      transfer: (u) => setTransferFor(u),
    }),
    [openIds],
  );

  if (users.isPending) return <Spinner className="size-4 text-text-3" label="Laddar" />;
  if (users.error) return <ErrorText error={errorMessage(users.error)} />;

  const active = users.data.users.filter((u) => u.active).sort(byName);
  const inactive = users.data.users.filter((u) => !u.active).sort(byName);
  const google = authMode.data === "google";

  return (
    <TeamActionsContext.Provider value={actions}>
      <div className="flex flex-col gap-8" data-testid="people-section">
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="max-w-lg text-[13px] text-text-2" data-testid="people-intro">
              De som får logga in i Redaktionen.{" "}
              {authMode.data === "google"
                ? "Var och en loggar in med Google på sin e-postadress."
                : authMode.data === "dev"
                  ? "I utvecklingsläget (bara lokalt) loggar man in genom att välja sig själv i en lista. E-postadressen används när Google-inloggningen är på."
                  : null}
            </p>
            {!adding && (
              <Button
                size="sm"
                onClick={() => {
                  setAdding(true);
                  setAdded(null);
                }}
                data-testid="people-add"
              >
                <UserPlus className="size-3.5" aria-hidden />
                Lägg till person
              </Button>
            )}
          </div>
          {adding && (
            <AddPerson
              google={google}
              onDone={(user) => {
                setAdding(false);
                if (user) setAdded(google ? `${user.name} är tillagd och kan logga in med Google på ${user.email}.` : `${user.name} är tillagd.`);
              }}
            />
          )}
          {added && (
            <p role="status" className="text-[13px] text-text-2" data-testid="people-added">
              {added}
            </p>
          )}
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line" data-testid="people-list">
            {active.map((u) => (
              <PersonRow key={u.id} user={u} isMe={u.id === me.id} google={google} />
            ))}
          </ul>
          {inactive.length > 0 && (
            <div className="flex flex-col gap-2" data-testid="people-inactive">
              <h3 className="text-[12.5px] font-medium text-text-3">Avstängda ({inactive.length})</h3>
              <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
                {inactive.map((u) => (
                  <PersonRow key={u.id} user={u} isMe={false} google={google} />
                ))}
              </ul>
            </div>
          )}
        </section>
        <AccountEvents people={users.data.users} />
        <Dialog open={offerFor !== null} onOpenChange={(o) => !o && setOfferFor(null)} title={offerFor ? `${offerFor.name} är avstängd` : ""}>
          {offerFor && (
            <AfterDeactivate
              user={offerFor}
              onMove={() => {
                setTransferFor(offerFor);
                setOfferFor(null);
              }}
              onClose={() => setOfferFor(null)}
            />
          )}
        </Dialog>
        {transferFor && <TransferBots from={transferFor} onClose={() => setTransferFor(null)} />}
      </div>
    </TeamActionsContext.Provider>
  );
}

/** Opening people, and the bot dialogs (move, the offer after deactivating), live in the section. */
type TeamActions = {
  openIds: ReadonlySet<string>;
  setOpen: (id: string, open: boolean) => void;
  offer: (user: AdminUser) => void;
  transfer: (user: AdminUser) => void;
};
const TeamActionsContext = createContext<TeamActions | null>(null);
function useTeamActions(): TeamActions {
  const ctx = useContext(TeamActionsContext);
  if (!ctx) throw new Error("useTeamActions outside PeopleSection");
  return ctx;
}

function AddPerson({ google, onDone }: { google: boolean; onDone: (user: AdminUser | null) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);

  const submit = async () => {
    const problem = validate(name, email);
    setEmailError(null);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const res = await api.admin.createUser({ name: name.trim(), email: email.trim(), role });
      storeAdminUser(qc, res.user);
      onDone(res.user);
    } catch (err) {
      const e = personError(err);
      setError(e.form);
      setEmailError(e.email);
      setBusy(false);
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-3 rounded-xl border border-line bg-surface-2/50 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      data-testid="people-add-form"
    >
      <h3 className="text-[13.5px] font-semibold">Ny person</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Namn" htmlFor="person-new-name">
          <TextInput id="person-new-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={100} autoFocus />
        </Field>
        <Field
          label="E-post"
          htmlFor="person-new-email"
          hint={google ? "Den adress personen loggar in med hos Google." : undefined}
          error={emailError}
        >
          <TextInput
            id="person-new-email"
            type="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setEmailError(null);
            }}
            aria-invalid={emailError ? true : undefined}
            autoComplete="off"
            spellCheck={false}
            maxLength={320}
          />
        </Field>
      </div>
      <div className="w-48">
        <Field label="Roll" htmlFor="person-new-role">
          <Select id="person-new-role" value={role} onChange={(e) => setRole(e.target.value === "admin" ? "admin" : "member")}>
            <option value="member">Medlem</option>
            <option value="admin">Admin</option>
          </Select>
        </Field>
      </div>
      <ErrorText error={error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy} data-testid="people-add-save">
          {busy && <Spinner />}
          Lägg till
        </Button>
        <Button onClick={() => onDone(null)} disabled={busy}>
          Avbryt
        </Button>
      </div>
    </form>
  );
}

function PersonRow({ user, isMe, google }: { user: AdminUser; isMe: boolean; google: boolean }) {
  // Kept in the section: a person moves between the lists when switched off or on, and stays open.
  const team = useTeamActions();
  const open = team.openIds.has(user.id);
  const setOpen = (o: boolean) => team.setOpen(user.id, o);
  const lastLogin = user.lastLoginAt ? `Senast inloggad ${formatRelative(user.lastLoginAt)}` : "Har inte loggat in";
  return (
    <li className={user.active ? "" : "bg-surface-2/40"} data-testid="person-row" data-person-email={user.email} data-active={user.active}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2/60"
        data-testid="person-toggle"
      >
        <span
          className={`inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-3 text-sm font-semibold ${user.active ? "" : "opacity-50"}`}
          aria-hidden
        >
          {user.name.slice(0, 1)}
        </span>
        <span className={`min-w-0 flex-1 ${user.active ? "" : "text-text-3"}`}>
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-[14px] font-medium">{user.name}</span>
            {isMe && <Badge>Du</Badge>}
            {user.role === "admin" && <Badge tone="accent">Admin</Badge>}
            {!user.active && (
              <Badge tone="danger" className="opacity-80">
                Avstängd
              </Badge>
            )}
          </span>
          <span className="mt-0.5 block truncate text-xs text-text-3">{user.email}</span>
          <span className="mt-0.5 block text-xs text-text-3" data-testid="person-facts">
            {!user.active && user.deactivatedAt ? (
              <span title={formatFull(user.deactivatedAt)}>Avstängd {formatWhen(user.deactivatedAt)}</span>
            ) : (
              <span title={user.lastLoginAt ? formatFull(user.lastLoginAt) : undefined}>{lastLogin}</span>
            )}
            {" · "}
            <span data-testid="person-google">{user.googleLinked ? "Google kopplat" : "Google inte kopplat"}</span>
            {user.slackMemberId && (
              <>
                {" · "}
                <span data-testid="person-slack-linked">Slack kopplat</span>
              </>
            )}
            {" · "}
            {user.botCount === 1 ? "1 bot" : `${user.botCount} bots`}
          </span>
        </span>
        <ChevronRight className={`size-4 shrink-0 text-text-3 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden />
      </button>
      {open && <PersonEditor user={user} isMe={isMe} google={google} onClose={() => setOpen(false)} />}
    </li>
  );
}

function PersonEditor({ user, isMe, google, onClose }: { user: AdminUser; isMe: boolean; google: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const team = useTeamActions();
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [role, setRole] = useState<Role>(user.role);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const emailChanged = email.trim().toLowerCase() !== user.email.toLowerCase();
  const dirty = name.trim() !== user.name || emailChanged || role !== user.role;

  const save = async () => {
    const problem = validate(name, email);
    setEmailError(null);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const res = await api.admin.updateUser(user.id, {
        ...(name.trim() !== user.name ? { name: name.trim() } : {}),
        ...(emailChanged ? { email: email.trim() } : {}),
        ...(role !== user.role ? { role } : {}),
      });
      storeAdminUser(qc, res.user);
      setName(res.user.name);
      setEmail(res.user.email);
      setRole(res.user.role);
      setSaved(true);
    } catch (err) {
      const e = personError(err);
      setError(e.form);
      setEmailError(e.email);
    } finally {
      setBusy(false);
    }
  };

  const id = (field: string) => `person-${user.id}-${field}`;

  return (
    <div className="flex flex-col gap-3 border-t border-line px-4 pt-3 pb-4" data-testid="person-editor">
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Namn" htmlFor={id("name")}>
            <TextInput id={id("name")} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" maxLength={100} />
          </Field>
          <Field label="Roll" htmlFor={id("role")} hint={isMe ? "Du kan inte ta bort din egen admin-behörighet." : undefined}>
            <Select
              id={id("role")}
              value={role}
              onChange={(e) => setRole(e.target.value === "admin" ? "admin" : "member")}
              disabled={isMe}
              data-testid="person-role"
            >
              <option value="member">{ROLE_LABELS.member}</option>
              <option value="admin">{ROLE_LABELS.admin}</option>
            </Select>
          </Field>
        </div>
        <div className="flex flex-col gap-1.5">
          <Field label="E-post" htmlFor={id("email")} error={emailError}>
            <TextInput
              id={id("email")}
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setEmailError(null);
              }}
              aria-invalid={emailError ? true : undefined}
              autoComplete="off"
              spellCheck={false}
              maxLength={320}
              data-testid="person-email"
            />
          </Field>
          <p
            className={`text-xs ${emailChanged && user.googleLinked ? "rounded-lg border border-attention-line/60 bg-attention-soft px-2.5 py-1.5 text-text" : "text-text-3"}`}
            data-testid="person-email-note"
          >
            {user.googleLinked
              ? "Byter du e-postadress kopplas Google-kontot bort. Nästa gång loggar personen in med Google på den nya adressen."
              : google
                ? "Personen loggar in med Google på den här adressen."
                : "Används när Google-inloggningen är på."}
          </p>
        </div>
        <PersonSlackId
          userId={user.id}
          current={user.slackMemberId}
          onSaved={(slackMemberId) => storeAdminUser(qc, { ...user, slackMemberId })}
        />
        <ErrorText error={error} />
        {saved && !error && !dirty && (
          <p role="status" className="text-[13px] text-text-3" data-testid="person-saved">
            Sparat
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" size="sm" disabled={busy || !dirty} data-testid="person-save">
            Spara
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose} disabled={busy}>
            Stäng
          </Button>
          <span className="flex-1" />
          {isMe ? (
            <span className="text-xs text-text-3">Du kan inte stänga av dig själv.</span>
          ) : user.active ? (
            <Button size="sm" onClick={() => setConfirm(true)} disabled={busy} className="text-danger" data-testid="person-deactivate">
              Stäng av…
            </Button>
          ) : (
            <Button size="sm" onClick={() => setConfirm(true)} disabled={busy} data-testid="person-reactivate">
              Återaktivera…
            </Button>
          )}
        </div>
      </form>
      <PersonBots user={user} onTransfer={() => team.transfer(user)} />
      <ActiveDialog user={user} open={confirm} onOpenChange={setConfirm} onDeactivatedWithBots={team.offer} />
    </div>
  );
}

/** Confirm switching a person off (or on again), saying plainly what happens. */
function ActiveDialog({
  user,
  open,
  onOpenChange,
  onDeactivatedWithBots,
}: {
  user: AdminUser;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeactivatedWithBots: (user: AdminUser) => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deactivate = user.active;

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.admin.updateUser(user.id, { active: !deactivate });
      storeAdminUser(qc, res.user);
      onOpenChange(false);
      if (deactivate && res.user.botCount > 0) onDeactivatedWithBots(res.user);
    } catch (err) {
      const e = personError(err);
      setError(e.form ?? e.email);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setError(null);
        onOpenChange(o);
      }}
      title={deactivate ? `Stäng av ${user.name}?` : `Återaktivera ${user.name}?`}
    >
      <div className="flex flex-col gap-4 text-[13.5px]" data-testid={deactivate ? "deactivate-dialog" : "reactivate-dialog"}>
        {deactivate ? (
          <ul className="flex list-disc flex-col gap-1.5 pl-5 text-text-2">
            <li>Hen loggas ut direkt på alla enheter och kan inte logga in igen.</li>
            <li>Uppdrag som hens bots håller på med stoppas. Det som redan hunnit göras ångras inte.</li>
            <li>Arbete som väntar i kö ställs in.</li>
            <li>Rutiner, bevakningar och genomsökningar pausas tills du återaktiverar hen.</li>
            <li>Hens Slack-kopplingar stängs av.</li>
            <li className="text-text">Inget raderas: bots, minne, trådar och logg finns kvar.</li>
          </ul>
        ) : (
          <ul className="flex list-disc flex-col gap-1.5 pl-5 text-text-2">
            <li>Hen kan logga in igen.</li>
            <li>Hens bots tar emot arbete igen. Rutiner fortsätter vid sin nästa tid.</li>
            <li>Slack-kopplingar som var påslagna startar igen.</li>
          </ul>
        )}
        <ErrorText error={error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => onOpenChange(false)} disabled={busy}>
            Avbryt
          </Button>
          <Button variant={deactivate ? "danger" : "primary"} onClick={() => void go()} disabled={busy} data-testid="active-confirm">
            {busy && <Spinner />}
            {deactivate ? `Stäng av ${user.name}` : `Återaktivera ${user.name}`}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
