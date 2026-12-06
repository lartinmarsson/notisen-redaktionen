import {
  type AskAccessResponse,
  CreateAskEntryRequestSchema,
  DecideExchangePermissionRequestSchema,
  type ExchangeResponse,
  ExchangesQuerySchema,
  type ExchangesResponse,
  type InboxResponse,
  UpdateAskEntryRequestSchema,
  UpdateAskPolicyRequestSchema,
} from "@redaktionen/shared";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import { askAccess, deleteAskEntry, saveAskEntry, setAskPolicy, updateAskEntry } from "../collab/access.js";
import type { AppContext } from "../context.js";
import { paramId, parse } from "../lib/validate.js";
import { loadOwnedBot } from "../services/bots.js";

/** Bot asks bot (exchanges), who may ask (S-03) and "Väntar på dig" (N-03). */
export function registerCollaborationRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  /** Recipient's owner: everything. Asker's owner: question, context, status, answer, cost. Others: 404. */
  app.get("/exchanges/:id", async (req): Promise<ExchangeResponse> => {
    const user = requireUser(req);
    return ctx.exchanges.detailFor(user, paramId(req.params, "Frågan"));
  });

  app.post("/exchanges/:id/permission", async (req): Promise<ExchangeResponse> => {
    const user = requireUser(req);
    const body = parse(DecideExchangePermissionRequestSchema, req.body);
    const row = await ctx.exchanges.decidePermission(user, paramId(req.params, "Frågan"), body);
    return ctx.exchanges.detailFor(user, row.id);
  });

  app.get("/bots/:id/exchanges", async (req): Promise<ExchangesResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    return ctx.exchanges.listForBot(user, bot, parse(ExchangesQuerySchema, req.query));
  });

  app.get("/bots/:id/ask-access", async (req): Promise<AskAccessResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    return { access: await askAccess(db, bot) };
  });

  app.put("/bots/:id/ask-access", async (req): Promise<AskAccessResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const body = parse(UpdateAskPolicyRequestSchema, req.body);
    const updated = await setAskPolicy(ctx, user, bot, body.policy);
    return { access: await askAccess(db, updated) };
  });

  app.post("/bots/:id/ask-access/entries", async (req, reply): Promise<AskAccessResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const body = parse(CreateAskEntryRequestSchema, req.body);
    await saveAskEntry(ctx, user, bot, body.subject, body.rule);
    reply.code(201);
    return { access: await askAccess(db, bot) };
  });

  app.patch("/bots/:id/ask-access/entries/:entryId", async (req): Promise<AskAccessResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    const body = parse(UpdateAskEntryRequestSchema, req.body);
    await updateAskEntry(ctx, user, bot, paramId(req.params, "Posten", "entryId"), body.rule);
    return { access: await askAccess(db, bot) };
  });

  app.delete("/bots/:id/ask-access/entries/:entryId", async (req): Promise<AskAccessResponse> => {
    const user = requireUser(req);
    const bot = await loadOwnedBot(db, paramId(req.params, "Boten"), user);
    await deleteAskEntry(ctx, user, bot, paramId(req.params, "Posten", "entryId"));
    return { access: await askAccess(db, bot) };
  });

  app.get("/inbox", async (req): Promise<InboxResponse> => {
    const user = requireUser(req);
    const items = await ctx.exchanges.inbox(user);
    return { items, count: items.length };
  });
}
