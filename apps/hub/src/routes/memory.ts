import {
  ImportMemoryRequestSchema,
  type ImportMemoryResponse,
  MemoryQuerySchema,
  type MemoryNoteResponse,
  type MemoryResponse,
  type OkResponse,
  UpdateMemoryRequestSchema,
} from "@redaktionen/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { memoryNotes } from "../db/schema.js";
import { notFound } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { logActivity } from "../services/activity.js";
import { loadOwnedBot } from "../services/bots.js";
import { findActiveNote, importNotes, listNotes, loadNoteView, publishMemoryChange } from "../services/memory.js";
import type { MemoryRow, UserRow } from "../services/serialize.js";

/** Memory is only ever visible to its owner; for anyone else a note does not exist. */
export function registerMemoryRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  async function loadOwnNote(user: UserRow, id: string): Promise<MemoryRow> {
    const note = await findActiveNote(db, id);
    if (!note || note.ownerId !== user.id) throw notFound("Anteckningen");
    return note;
  }

  app.get("/memory", async (req): Promise<MemoryResponse> => {
    const user = requireUser(req);
    const q = parse(MemoryQuerySchema, req.query);
    if (q.botId) await loadOwnedBot(db, q.botId, user);
    return { notes: await listNotes(db, user.id, q) };
  });

  /** Always into the caller's own user-scope memory: there is no owner or bot to name. */
  app.post("/memory/import", async (req): Promise<ImportMemoryResponse> => {
    const user = requireUser(req);
    const { text } = parse(ImportMemoryRequestSchema, req.body);
    return importNotes(ctx, user.id, text);
  });

  app.patch("/memory/:id", async (req): Promise<MemoryNoteResponse> => {
    const user = requireUser(req);
    const note = await loadOwnNote(user, paramId(req.params, "Anteckningen"));
    const { text } = parse(UpdateMemoryRequestSchema, req.body);
    await db.update(memoryNotes).set({ text, updatedAt: new Date() }).where(eq(memoryNotes.id, note.id));
    await logActivity(db, {
      actorType: "user",
      actorId: user.id,
      type: "memory.updated",
      objectType: "memory_note",
      objectId: note.id,
      botId: note.botId,
      ownerId: user.id,
      payload: { scope: note.scope },
    });
    publishMemoryChange(ctx, user.id, "updated", note);
    return { note: (await loadNoteView(db, note.id))! };
  });

  app.delete("/memory/:id", async (req): Promise<OkResponse> => {
    const user = requireUser(req);
    const note = await loadOwnNote(user, paramId(req.params, "Anteckningen"));
    await db.delete(memoryNotes).where(eq(memoryNotes.id, note.id));
    await logActivity(db, {
      actorType: "user",
      actorId: user.id,
      type: "memory.deleted",
      objectType: "memory_note",
      objectId: note.id,
      botId: note.botId,
      ownerId: user.id,
      payload: { scope: note.scope },
    });
    publishMemoryChange(ctx, user.id, "deleted", note);
    return { ok: true };
  });
}
