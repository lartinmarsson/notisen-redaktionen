import type { FastifyInstance } from "fastify";
import { SESSION_COOKIE, userFromToken } from "../auth/sessions.js";
import type { AppContext } from "../context.js";

/** GET /ws — one socket per logged-in session, authenticated by the session cookie. */
export function registerRealtimeRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get("/ws", { websocket: true }, async (socket, req) => {
    const user = await userFromToken(ctx, req.cookies[SESSION_COOKIE]);
    if (!user) {
      socket.close(4401, "Inte inloggad");
      return;
    }
    const remove = ctx.realtime.add(user.id, socket);
    socket.on("close", remove);
    socket.send(JSON.stringify({ type: "hello", userId: user.id }));
  });
}
