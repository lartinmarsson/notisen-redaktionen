import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { SESSION_COOKIE, userFromToken } from "../auth/sessions.js";
import type { AppContext } from "../context.js";

/**
 * GET /ws — one socket per logged-in session, authenticated by the session cookie.
 * Browsers always send Origin: a handshake from any origin but WEB_ORIGIN is refused (403)
 * before the upgrade, so other sites cannot ride on the cookie. No Origin (curl, scripts) is allowed.
 */
export function registerRealtimeRoutes(app: FastifyInstance, ctx: AppContext): void {
  const preValidation = async (req: FastifyRequest, reply: FastifyReply) => {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== ctx.config.webOrigin) {
      return reply
        .code(403)
        .send({ error: { code: "forbidden", message: "Anslutningen kommer från en otillåten webbplats." } });
    }
  };
  app.get("/ws", { websocket: true, preValidation }, async (socket, req) => {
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
