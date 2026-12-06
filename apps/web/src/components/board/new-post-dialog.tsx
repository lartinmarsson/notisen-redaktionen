"use client";

import type { BoardPostKind } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { qk, upsertBoardPost } from "@/lib/queries";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, TextArea, TextInput } from "../ui/field";
import { Segmented } from "../ui/segmented";
import { Spinner } from "../ui/spinner";

/** A person puts up a post (POST /board) and lands on it. */
export function NewPostDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [area, setArea] = useState("");
  const [kind, setKind] = useState<BoardPostKind>("finding");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError("Skriv en rubrik.");
    setBusy(true);
    setError(null);
    try {
      const res = await api.createBoardPost({ title: title.trim(), body: body.trim(), area: area.trim() || null, kind });
      qc.setQueryData(qk.boardPost(res.post.id), res);
      upsertBoardPost(qc, res.post);
      onClose();
      router.push(`/anslagstavla/${res.post.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Nytt inlägg" description="Syns för alla i teamet.">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" data-testid="new-post-form">
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium" id="new-post-kind">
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
            ]}
          />
        </div>
        <Field label="Rubrik" htmlFor="new-post-title">
          <TextInput id="new-post-title" autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Text" htmlFor="new-post-body" hint="Valfritt.">
          <TextArea id="new-post-body" rows={5} maxLength={10000} value={body} onChange={(e) => setBody(e.target.value)} />
        </Field>
        <Field label="Område" htmlFor="new-post-area" hint="Valfritt, t.ex. ekonomi eller sälj. Botar med samma område hittar det lättare.">
          <TextInput id="new-post-area" maxLength={200} value={area} onChange={(e) => setArea(e.target.value)} />
        </Field>
        <ErrorText error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Avbryt</Button>
          <Button type="submit" variant="primary" disabled={busy || !title.trim()}>
            {busy && <Spinner className="size-3.5" />}
            Sätt upp
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
