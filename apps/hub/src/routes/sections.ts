import {
  type BotSection,
  type BotSectionResponse,
  type BotSectionsResponse,
  CreateBotSectionRequestSchema,
  type OkResponse,
  OrderBotSectionsRequestSchema,
  SECTIONS_MAX,
  UpdateBotSectionRequestSchema,
} from "@redaktionen/shared";
import { and, asc, count, eq, max } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { bots, botSections } from "../db/schema.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { paramId, parse } from "../lib/validate.js";
import { isUniqueViolation, publishBot } from "../services/bots.js";

type SectionRow = typeof botSections.$inferSelect;
const toSection = (s: SectionRow): BotSection => ({ id: s.id, name: s.name, position: s.position });

/**
 * Sections: the person's own headings for sorting their bots in the sidebar. Only the person's own;
 * anyone else's is "not found". A bot is put in a section with PATCH /bots/:id { sectionId }.
 */
export function registerSectionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  const list = async (ownerId: string) =>
    (await db.select().from(botSections).where(eq(botSections.ownerId, ownerId)).orderBy(asc(botSections.position), asc(botSections.createdAt))).map(
      toSection,
    );

  async function own(ownerId: string, id: string): Promise<SectionRow> {
    const [row] = await db
      .select()
      .from(botSections)
      .where(and(eq(botSections.id, id), eq(botSections.ownerId, ownerId)));
    if (!row) throw notFound("Sektionen");
    return row;
  }

  const taken = (name: string) => conflict(`Du har redan en sektion som heter "${name}".`);

  app.get("/bot-sections", async (req): Promise<BotSectionsResponse> => ({ sections: await list(requireUser(req).id) }));

  app.post("/bot-sections", async (req, reply): Promise<BotSectionResponse> => {
    const user = requireUser(req);
    const { name } = parse(CreateBotSectionRequestSchema, req.body);
    const [{ n, last } = { n: 0, last: null }] = await db
      .select({ n: count(), last: max(botSections.position) })
      .from(botSections)
      .where(eq(botSections.ownerId, user.id));
    if (n >= SECTIONS_MAX) throw badRequest(`Du kan ha högst ${SECTIONS_MAX} sektioner.`);
    try {
      const [row] = await db
        .insert(botSections)
        .values({ ownerId: user.id, name, position: (last ?? -1) + 1 })
        .returning();
      reply.code(201);
      return { section: toSection(row!) };
    } catch (err) {
      if (isUniqueViolation(err)) throw taken(name);
      throw err;
    }
  });

  app.patch("/bot-sections/:id", async (req): Promise<BotSectionResponse> => {
    const user = requireUser(req);
    const section = await own(user.id, paramId(req.params, "Sektionen"));
    const { name } = parse(UpdateBotSectionRequestSchema, req.body);
    try {
      const [row] = await db.update(botSections).set({ name }).where(eq(botSections.id, section.id)).returning();
      return { section: toSection(row!) };
    } catch (err) {
      if (isUniqueViolation(err)) throw taken(name);
      throw err;
    }
  });

  /** The whole order at once: every one of the person's sections, each once. */
  app.put("/bot-sections/order", async (req): Promise<BotSectionsResponse> => {
    const user = requireUser(req);
    const { ids } = parse(OrderBotSectionsRequestSchema, req.body);
    const current = await list(user.id);
    if (ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every((id) => current.some((s) => s.id === id))) {
      throw badRequest("Ordningen ska innehålla alla dina sektioner, var och en en gång.");
    }
    await db.transaction(async (tx) => {
      for (const [position, id] of ids.entries()) await tx.update(botSections).set({ position }).where(eq(botSections.id, id));
    });
    return { sections: await list(user.id) };
  });

  /** Removes the heading only: its bots stay, without a section. */
  app.delete("/bot-sections/:id", async (req): Promise<OkResponse> => {
    const user = requireUser(req);
    const section = await own(user.id, paramId(req.params, "Sektionen"));
    const inside = await db.select({ id: bots.id }).from(bots).where(eq(bots.sectionId, section.id));
    await db.delete(botSections).where(eq(botSections.id, section.id));
    // The bots' section was cleared by the database: tell the person's open windows.
    for (const b of inside) await publishBot(ctx, b.id);
    return { ok: true };
  });
}
