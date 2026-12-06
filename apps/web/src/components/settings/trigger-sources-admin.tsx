"use client";

import type {
  AdminConnector,
  ConnectorTool,
  ConnectorTriggerKind,
  JsonObject,
  TestTriggerSourceResponse,
  TriggerSource,
  TriggerSourcePaths,
} from "@redaktionen/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { formatFull, formatWhen } from "@/lib/format";
import { qk, useConnectorTools } from "@/lib/queries";
import { safeHttpLink } from "../proactive/connector-items";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";

const KIND_LABEL: Record<ConnectorTriggerKind, string> = { mail: "Nytt mejl", file: "Ny fil" };

type PathKey = keyof TriggerSourcePaths;
const PATHS: { key: PathKey; label: string; mail: string; file: string; required?: boolean }[] = [
  { key: "items", label: "Listan", mail: "messages", file: "files", required: true },
  { key: "id", label: "Id", mail: "id", file: "fileId", required: true },
  { key: "title", label: "Rubrik", mail: "subject", file: "name" },
  { key: "from", label: "Från", mail: "from", file: "owner" },
  { key: "time", label: "Tid", mail: "date", file: "modifiedTime" },
  { key: "link", label: "Länk", mail: "webLink", file: "url" },
  { key: "snippet", label: "Utdrag", mail: "snippet", file: "" },
  { key: "folder", label: "Mapp", mail: "folder", file: "folder" },
];

/** The admin's sources for one connector (GET .../trigger-sources). */
export function useTriggerSources(connectorId: string, enabled = true) {
  return useQuery({
    queryKey: qk.admin.triggerSources(connectorId),
    queryFn: () => api.admin.triggerSources(connectorId),
    select: (d) => d.sources,
    enabled,
  });
}

/** A tool a trigger may poll: reviewed as read, no action categories, not forbidden. */
function pollable(t: ConnectorTool): boolean {
  return t.reviewed && t.toolClass === "read" && t.categories.length === 0 && !t.forbidden;
}

type Draft = { tool: string; args: string; paths: Record<PathKey, string> };

function draftOf(source: TriggerSource | undefined): Draft {
  const paths = Object.fromEntries(PATHS.map((p) => [p.key, source?.paths[p.key] ?? ""])) as Record<PathKey, string>;
  return { tool: source?.tool ?? "", args: source ? JSON.stringify(source.arguments, null, 2) : "{}", paths };
}

/** The JSON object in the arguments box, or a Swedish error. */
function parseArgs(text: string): { value: JsonObject } | { error: string } {
  if (!text.trim()) return { value: {} };
  try {
    const v: unknown = JSON.parse(text);
    if (v === null || typeof v !== "object" || Array.isArray(v)) return { error: "Argumenten måste vara ett JSON-objekt, till exempel {\"since\": \"{{since}}\"}." };
    return { value: v as JsonObject };
  } catch {
    return { error: "Argumenten är inte giltig JSON. Kontrollera citattecken och kommatecken." };
  }
}

function SourceForm({ connector, kind, source }: { connector: AdminConnector; kind: ConnectorTriggerKind; source: TriggerSource | undefined }) {
  const qc = useQueryClient();
  const tools = useConnectorTools(connector.id);
  const [draft, setDraft] = useState<Draft>(() => draftOf(source));
  const [busy, setBusy] = useState<"save" | "test" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [test, setTest] = useState<TestTriggerSourceResponse | null>(null);
  const id = `ts-${connector.id}-${kind}`;
  const set = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setSaved(false);
  };
  const setPath = (key: PathKey, value: string) => set({ paths: { ...draft.paths, [key]: value } });

  /** The request body, or a Swedish error. */
  const body = () => {
    if (!draft.tool) return { error: "Välj vilket verktyg som ska kontrolleras." };
    if (!draft.paths.id.trim()) return { error: "Ange var id finns i varje post – utan id kan inget starta." };
    const args = parseArgs(draft.args);
    if ("error" in args) return args;
    const opt = (k: PathKey) => draft.paths[k].trim() || null;
    const paths: TriggerSourcePaths = {
      items: draft.paths.items.trim(),
      id: draft.paths.id.trim(),
      title: opt("title"),
      from: opt("from"),
      time: opt("time"),
      link: opt("link"),
      snippet: opt("snippet"),
      folder: opt("folder"),
    };
    return { value: { tool: draft.tool, arguments: args.value, paths } };
  };

  const run = async (what: "save" | "test" | "delete") => {
    setError(null);
    setSaved(false);
    if (what === "test") setTest(null);
    let req: ReturnType<typeof body> | null = null;
    if (what !== "delete") {
      req = body();
      if ("error" in req) return setError(req.error);
    }
    setBusy(what);
    try {
      if (what === "delete") {
        await api.admin.deleteTriggerSource(connector.id, kind);
        setDraft(draftOf(undefined));
        setTest(null);
      } else if (what === "save" && req && "value" in req) {
        await api.admin.putTriggerSource(connector.id, kind, req.value);
        setSaved(true);
      } else if (req && "value" in req) {
        setTest(await api.admin.testTriggerSource(connector.id, kind, req.value));
      }
      if (what !== "test") void qc.invalidateQueries({ queryKey: qk.admin.triggerSources(connector.id) });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const list = tools.data ?? [];
  const chosen = list.find((t) => t.name === draft.tool);
  const argsError = (() => {
    const r = parseArgs(draft.args);
    return "error" in r ? r.error : null;
  })();
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void run("save");
      }}
      data-testid="trigger-source-form"
      data-kind={kind}
    >
      {source && (
        <p className="text-[12.5px] text-text-3" data-testid="trigger-source-saved">
          Sparad {formatWhen(source.updatedAt)}. Ägare kan nu skapa ”{KIND_LABEL[kind]}” för bots med åtkomst till {connector.name}.
        </p>
      )}
      <Field
        label="Verktyg"
        htmlFor={`${id}-tool`}
        hint="Ett verktyg som listar mejl eller filer. Det måste vara godkänt som läsverktyg utan kategorier, annars pausas triggerna."
      >
        {tools.isPending ? (
          <Spinner className="size-4 text-text-3" label="Laddar verktyg" />
        ) : (
          <Select id={`${id}-tool`} value={draft.tool} onChange={(e) => set({ tool: e.target.value })} data-testid="trigger-source-tool">
            <option value="">Välj verktyg</option>
            {list.map((t) => (
              <option key={t.id} value={t.name}>
                {t.name}
                {pollable(t) ? "" : " (inte godkänt som läsverktyg)"}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {chosen && !pollable(chosen) && (
        <p className="text-[12.5px] text-attention" data-testid="trigger-source-tool-warning">
          {chosen.name} är inte godkänt som läsverktyg utan kategorier. Godkänn det under Godkänn verktyg först.
        </p>
      )}
      <Field label="Argument (JSON)" htmlFor={`${id}-args`} error={argsError}>
        <TextArea
          id={`${id}-args`}
          rows={Math.min(8, Math.max(3, draft.args.split("\n").length))}
          className="font-mono text-[12.5px]"
          spellCheck={false}
          value={draft.args}
          onChange={(e) => set({ args: e.target.value })}
          placeholder={kind === "mail" ? '{"since": "{{since}}", "folder": "{{folder}}"}' : '{"modifiedAfter": "{{sinceUnix}}"}'}
          data-testid="trigger-source-args"
        />
      </Field>
      <div className="rounded-lg bg-surface-2 px-3 py-2 text-[12px] leading-relaxed text-text-2" data-testid="trigger-source-help">
        <p className="font-medium text-text">Platshållare i argumenten</p>
        <ul className="mt-0.5 grid gap-x-4 sm:grid-cols-2">
          <li>
            <code>{"{{since}}"}</code> tid att titta tillbaka till (ISO)
          </li>
          <li>
            <code>{"{{sinceUnix}}"}</code> samma i sekunder
          </li>
          <li>
            <code>{"{{sinceDate}}"}</code> samma som ÅÅÅÅ-MM-DD
          </li>
          <li>
            <code>{"{{folder}}"}</code> bevakningens mapp
          </li>
          <li>
            <code>{"{{query}}"}</code> bevakningens ord
          </li>
        </ul>
        <p className="mt-1">
          Sökvägarna nedan pekar in i verktygets svar med punkter och index, till exempel <code>result.messages</code> eller{" "}
          <code>headers[0].value</code>. <code>$</code> betyder värdet självt. Listan och Id krävs, resten är frivilligt.
        </p>
      </div>
      <fieldset className="grid gap-x-3 gap-y-2 sm:grid-cols-2">
        <legend className="mb-1 text-[13px] font-medium">Sökvägar i svaret</legend>
        {PATHS.map((p) => (
          <label key={p.key} className="flex flex-col gap-1 text-[12.5px]">
            <span className="text-text-2">
              {p.label}
              {p.required ? " *" : ""}
            </span>
            <TextInput
              value={draft.paths[p.key]}
              onChange={(e) => setPath(p.key, e.target.value)}
              placeholder={kind === "mail" ? p.mail : p.file}
              className="h-8 font-mono text-[12.5px]"
              spellCheck={false}
              data-testid={`trigger-source-path-${p.key}`}
            />
          </label>
        ))}
      </fieldset>
      <ErrorText error={error} />
      {saved && (
        <p role="status" className="text-[12.5px] text-text-2" data-testid="trigger-source-ok">
          Källan sparades.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={busy !== null} data-testid="trigger-source-save">
          Spara
        </Button>
        <Button size="sm" disabled={busy !== null} onClick={() => void run("test")} data-testid="trigger-source-test">
          {busy === "test" && <Spinner className="size-3" />}
          Testa
        </Button>
        {source && (
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void run("delete")} data-testid="trigger-source-delete">
            Ta bort källan
          </Button>
        )}
      </div>
      {test && <TestResult result={test} kind={kind} />}
    </form>
  );
}

/** "Testa": the first five items as plain data, or the hub's error (never HTML). */
function TestResult({ result, kind }: { result: TestTriggerSourceResponse; kind: ConnectorTriggerKind }) {
  if (result.error) {
    return (
      <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[13px]" data-testid="trigger-source-test-error" data-code={result.errorCode ?? undefined}>
        {result.error}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1.5" data-testid="trigger-source-test-result">
      <p className="text-[12.5px] text-text-2" data-testid="trigger-source-test-summary">
        {result.total === 0
          ? "Verktyget svarade men listan var tom just nu."
          : `${result.total} ${result.total === 1 ? "post" : "poster"} hittades${result.items.length < result.total ? `, de första ${result.items.length} visas` : ""}.`}
        {result.withoutId > 0 && (
          <span className="text-attention" data-testid="trigger-source-test-without-id">
            {" "}
            {result.withoutId} saknar id och skulle aldrig starta något – kontrollera sökvägen för Id.
          </span>
        )}
      </p>
      {result.items.length > 0 && (
        <div className="scroll-thin overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[480px] text-left text-[12px]">
            <thead className="bg-surface-2 text-text-3">
              <tr>
                <th className="px-2 py-1 font-medium">{kind === "mail" ? "Ämne" : "Namn"}</th>
                <th className="px-2 py-1 font-medium">Från</th>
                <th className="px-2 py-1 font-medium">Tid</th>
                <th className="px-2 py-1 font-medium">Mapp</th>
                <th className="px-2 py-1 font-medium">Id</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {result.items.map((item) => {
                const href = safeHttpLink(item.link);
                return (
                  <tr key={item.externalId} className="align-top" data-testid="trigger-source-test-item">
                    <td className="max-w-[220px] px-2 py-1">
                      <span className="block [overflow-wrap:anywhere]">
                        {href ? (
                          <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-accent-text hover:underline">
                            {item.title || "(tomt)"}
                          </a>
                        ) : (
                          item.title || "(tomt)"
                        )}
                      </span>
                      {item.snippet && <span className="block text-text-3 [overflow-wrap:anywhere]">{item.snippet.slice(0, 120)}</span>}
                    </td>
                    <td className="px-2 py-1 [overflow-wrap:anywhere]">{item.from ?? "–"}</td>
                    <td className="px-2 py-1 whitespace-nowrap">{item.time ? <time title={formatFull(item.time)}>{formatWhen(item.time)}</time> : "–"}</td>
                    <td className="px-2 py-1">{item.folder ?? "–"}</td>
                    <td className="max-w-[120px] truncate px-2 py-1 font-mono text-text-3" title={item.externalId}>
                      {item.externalId}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * "Källa för triggers" (R-08): per connector and kind, which tool the hub polls for "Nytt mejl" / "Ny fil", with
 * which arguments, and where the items are in its answer. "Testa" shows what it would find.
 */
export function TriggerSourcesAdmin({ connector }: { connector: AdminConnector }) {
  const sources = useTriggerSources(connector.id);
  const [kind, setKind] = useState<ConnectorTriggerKind>("mail");
  if (sources.isPending) return <Spinner className="size-4 text-text-3" label="Laddar källor" />;
  if (sources.error) return <p className="text-[13px] text-danger">{errorMessage(sources.error)}</p>;
  const source = sources.data.find((s) => s.kind === kind);
  return (
    <section className="flex flex-col gap-3" data-testid="trigger-sources-admin" aria-label={`Källa för triggers i ${connector.name}`}>
      <div>
        <h5 className="text-[13.5px] font-semibold">Källa för triggers</h5>
        <p className="text-[12.5px] text-text-3">
          Hubben kontrollerar ett läsverktyg med jämna mellanrum, med ägarens egen inloggning, och startar botens uppgift när
          något nytt dyker upp. Ställ in det här en gång, så kan ägarna skapa ”Nytt mejl” eller ”Ny fil” för sina bots.
        </p>
      </div>
      <Segmented
        label="Typ av källa"
        value={kind}
        onChange={setKind}
        options={(["mail", "file"] as const).map((k) => ({
          value: k,
          label: (
            <span className="inline-flex items-center gap-1.5">
              {KIND_LABEL[k]}
              {sources.data.some((s) => s.kind === k) && <Badge tone="accent">Klar</Badge>}
            </span>
          ),
        }))}
        testId="trigger-source-kind"
        className="self-start"
      />
      <SourceForm key={kind} connector={connector} kind={kind} source={source} />
    </section>
  );
}

/** One line on the connector card: which sources are set up. */
export function TriggerSourcesSummary({ connectorId }: { connectorId: string }) {
  const sources = useTriggerSources(connectorId);
  if (!sources.data || sources.data.length === 0) return null;
  return (
    <span data-testid="trigger-sources-summary">
      {" · triggers: "}
      {sources.data.map((s) => `${KIND_LABEL[s.kind].toLowerCase()} via ${s.tool}`).join(", ")}
    </span>
  );
}
