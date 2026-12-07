import type { HealthResponse, ModelsResponse, OutboxResponse, SettingsResponse, UsersResponse } from "@redaktionen/shared";
import { asc, desc, eq, isNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { outbox, users } from "../db/schema.js";
import { iso } from "../lib/time.js";
import { listModels } from "../services/providers.js";
import { toUser } from "../services/serialize.js";
import { getSettings, settingsResponse } from "../services/settings.js";

export function registerSystemRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;

  app.get("/health", async (_req, reply): Promise<HealthResponse> => {
    let database: "ok" | "error" = "ok";
    try {
      await db.execute(sql`select 1`);
    } catch {
      database = "error";
      reply.code(503);
    }
    return { status: "ok", database, time: iso(new Date()) };
  });

  app.get("/settings", async (req): Promise<SettingsResponse> => {
    const user = requireUser(req);
    return settingsResponse(ctx.config, user, await getSettings(db));
  });

  app.get("/users", async (req): Promise<UsersResponse> => {
    requireUser(req);
    // M7: deactivated people are not listed (pickers, the team); history keeps their names. Admins: GET /admin/users.
    return { users: (await db.select().from(users).where(isNull(users.deactivatedAt)).orderBy(asc(users.name))).map(toUser) };
  });

  app.get("/models", async (req): Promise<ModelsResponse> => {
    requireUser(req);
    return { models: await listModels(db, { onlyUsable: true, purpose: "chat" }) };
  });

  if (ctx.config.authMode === "dev") {
    /** Mail "sent" by the logged-in user's bots through the dev-outbox transport. */
    app.get("/dev/outbox", async (req): Promise<OutboxResponse> => {
      const user = requireUser(req);
      const rows = await db.select().from(outbox).where(eq(outbox.userId, user.id)).orderBy(desc(outbox.createdAt));
      return {
        emails: rows.map((r) => ({
          id: r.id,
          userId: r.userId,
          botId: r.botId,
          runId: r.runId,
          to: r.to,
          subject: r.subject,
          body: r.body,
          transport: r.transport,
          createdAt: iso(r.createdAt),
        })),
      };
    });
  }
}
