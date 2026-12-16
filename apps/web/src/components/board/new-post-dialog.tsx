"use client";

import type { BoardPostKind, TaskPriority } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { fromLocalInput } from "@/lib/format";
import { TASK_PRIORITY_LABELS } from "@/lib/labels";
import { qk, upsertBoardPost, useBots } from "@/lib/queries";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, Select, TextArea, TextInput } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";

const PRIORITIES: TaskPriority[] = ["low", "normal", "high", "urgent"];

/**
 * A person puts up a post (POST /board) or a task (POST /board/tasks) and lands on it. A task goes to one of
 * your own bots; the checker is another of your bots, or you.
 */
export function NewPostDialog({ onClose, initialKind = "finding" }: { onClose: () => void; initialKind?: BoardPostKind }) {
  const qc = useQueryClient();
  const router = useRouter();
  const bots = useBots();
  const own = (bots.data ?? []).filter((b) => !b.archived);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [area, setArea] = useState("");
  const [kind, setKind] = useState<BoardPostKind>(initialKind);
  const [expected, setExpected] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [verifierId, setVerifierId] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("normal");
  const [deadline, setDeadline] = useState("");
  const [affects, setAffects] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const task = kind === "task";

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError("Skriv en rubrik.");
    if (task && !expected.trim()) return setError("Skriv hur man ser att ärendet är löst (Klart när).");
    if (task && !assigneeId) return setError("Välj en ansvarig bot.");
    setBusy(true);
    setError(null);
    try {
      const res = task
        ? await api.createBoardTask({
            title: title.trim(),
            body: body.trim(),
            area: area.trim() || null,
            expected: expected.trim(),
            assigneeBotId: assigneeId,
            verifierBotId: verifierId || null,
            priority,
            deadline: deadline ? fromLocalInput(`${deadline}T23:59`) : null,
            affects: affects.trim() || null,
          })
        : await api.createBoardPost({ title: title.trim(), body: body.trim(), area: area.trim() || null, kind: kind as "finding" | "question" });
      qc.setQueryData(qk.boardPost(res.post.id), res);
      upsertBoardPost(qc, res.post);
      if (task) {
        void qc.invalidateQueries({ queryKey: qk.messages(assigneeId) });
        void qc.invalidateQueries({ queryKey: qk.runs(assigneeId) });
      }
      onClose();
      router.push(`/anslagstavla/${res.post.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={task ? "Nytt ärende" : "Nytt inlägg"}
      description={task ? "Syns för alla i teamet. Om artikeln redan har ett öppet ärende visas det i stället." : "Syns för alla i teamet."}
    >
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" data-testid="new-post-form">
        <div className="flex flex-col gap-1.5">
          <span className="text-[13.5px] font-medium" id="new-post-kind">
            Typ
          </span>
          <Segmented<BoardPostKind>
            label="Typ"
            value={kind}
            onChange={setKind}
            className="self-start"
            options={[
              { value: "finding", label: "Fynd" },
              { value: "question", label: "Fråga" },
              { value: "task", label: "Ärende" },
            ]}
          />
        </div>
        <Field label="Rubrik" htmlFor="new-post-title">
          <TextInput id="new-post-title" autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label={task ? "Beskrivning" : "Text"} htmlFor="new-post-body" hint={task ? "Ange gärna artikellänk eller artikelnummer, t.ex. Artikel 226791. Utelämna privata uppgifter." : "Valfritt."}>
          <TextArea id="new-post-body" rows={task ? 3 : 5} maxLength={10000} value={body} onChange={(e) => setBody(e.target.value)} />
        </Field>
        {task && (
          <>
            <Field label="Klart när" htmlFor="new-task-expected" hint="Hur man ser att det är löst, så att kontrollanten kan pröva det.">
              <TextArea id="new-task-expected" rows={2} maxLength={2000} value={expected} onChange={(e) => setExpected(e.target.value)} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Ansvarig bot" htmlFor="new-task-assignee">
                <Select
                  id="new-task-assignee"
                  value={assigneeId}
                  onChange={(e) => {
                    setAssigneeId(e.target.value);
                    if (e.target.value === verifierId) setVerifierId("");
                  }}
                  data-testid="new-task-assignee"
                >
                  <option value="">Välj bot</option>
                  {own.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Kontrollant" htmlFor="new-task-verifier" hint="Ingen bot: du kontrollerar själv.">
                <Select id="new-task-verifier" value={verifierId} onChange={(e) => setVerifierId(e.target.value)} data-testid="new-task-verifier">
                  <option value="">Jag själv</option>
                  {own
                    .filter((b) => b.id !== assigneeId)
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </Select>
              </Field>
              <Field label="Prioritet" htmlFor="new-task-priority">
                <Select id="new-task-priority" value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
                  {PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {TASK_PRIORITY_LABELS[p]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Deadline" htmlFor="new-task-deadline" hint="Valfritt.">
                <TextInput id="new-task-deadline" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
              </Field>
            </div>
            <Field label="Berörda sajter eller system" htmlFor="new-task-affects" hint="Valfritt.">
              <TextInput id="new-task-affects" maxLength={500} value={affects} onChange={(e) => setAffects(e.target.value)} />
            </Field>
          </>
        )}
        <Field label="Område" htmlFor="new-post-area" hint="Valfritt, t.ex. ekonomi eller sälj. Botar med samma område hittar det lättare.">
          <TextInput id="new-post-area" maxLength={200} value={area} onChange={(e) => setArea(e.target.value)} />
        </Field>
        <ErrorText error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Avbryt</Button>
          <Button type="submit" variant="primary" disabled={busy || !title.trim() || (task && (!expected.trim() || !assigneeId))}>
            {busy && <Spinner className="size-3.5" />}
            {task ? "Skapa ärende" : "Sätt upp"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
