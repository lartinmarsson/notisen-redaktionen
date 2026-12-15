import {
  CreateMemoryRequestSchema,
  ImportMemoryRequestSchema,
  type ImportMemoryResponse,
  MemoryQuerySchema,
  type MemoryNoteResponse,
  type MemoryResponse,
  type OkResponse,
  UpdateMemoryRequestSchema,
} from "@redaktionen/shared";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { paramId, parse } from "../lib/validate.js";
import { loadOwnedBot } from "../services/bots.js";
import { createManualNote, editOwnNote, importNotes, listNotes } from "../services/memory.js";

/** Memory is only ever visible to its owner; for anyone else a note does not exist. */
export function registerMemoryRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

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

  app.post("/memory", async (req, reply): Promise<MemoryNoteResponse> => {
    const user = requireUser(req);
    const note = await createManualNote(ctx, user.id, parse(CreateMemoryRequestSchema, req.body));
    reply.code(201);
    return { note };
  });

  app.patch("/memory/:id", async (req): Promise<MemoryNoteResponse> => {
    const user = requireUser(req);
    const id = paramId(req.params, "Anteckningen");
    return { note: await editOwnNote(ctx, user.id, id, parse(UpdateMemoryRequestSchema, req.body)) };
  });

  app.delete("/memory/:id", async (req): Promise<OkResponse> => {
    const user = requireUser(req);
    await editOwnNote(ctx, user.id, paramId(req.params, "Anteckningen"), { action: "trash" });
    return { ok: true };
  });
}
