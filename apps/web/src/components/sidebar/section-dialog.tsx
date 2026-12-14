"use client";

import { type BotSection, SECTION_NAME_MAX } from "@redaktionen/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { qk, upsertBot } from "@/lib/queries";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { ErrorText, Field, TextInput } from "../ui/field";

/** What the dialog is for: a new section (and, with `botId`, that bot goes into it) or a new name for one. */
export type SectionDialogTarget = { create: true; botId?: string } | { rename: BotSection };

/** Names a section: the person's own heading for sorting their bots in the sidebar. */
export function SectionDialog({ target, onClose }: { target: SectionDialogTarget; onClose: () => void }) {
  const renaming = "rename" in target ? target.rename : null;
  const [name, setName] = useState(renaming?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (renaming) {
        await api.renameSection(renaming.id, { name: name.trim() });
      } else {
        const { section } = await api.createSection({ name: name.trim() });
        const botId = "create" in target ? target.botId : undefined;
        if (botId) upsertBot(qc, (await api.updateBot(botId, { sectionId: section.id })).bot);
      }
      await qc.invalidateQueries({ queryKey: qk.sections });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      // The section may have been created before the bot failed to move: show it.
      void qc.invalidateQueries({ queryKey: qk.sections });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={renaming ? "Byt namn på sektionen" : "Skapa sektion"}
      description={renaming ? undefined : "En rubrik i menyn som du samlar bots under, till exempel Redaktionen eller Finans. Bara du ser den."}
    >
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" data-testid="section-form">
        <Field label="Namn" htmlFor="section-name">
          <TextInput
            id="section-name"
            autoFocus
            maxLength={SECTION_NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
            data-testid="section-name"
          />
        </Field>
        <ErrorText error={error} />
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Avbryt</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || name.trim() === "" || (renaming !== null && name.trim() === renaming.name)}
            data-testid="section-save"
          >
            {renaming ? "Spara" : "Skapa"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
