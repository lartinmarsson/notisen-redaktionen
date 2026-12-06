import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { sessionKey, sessionToken, userFromToken } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import type { UserRow } from "../services/serialize.js";

/**
 * GET /ws — one socket per logged-in session, authenticated by the session cookie.
 * Browsers always send Origin: a handshake from any origin but WEB_ORIGIN is refused (403)
 * before the upgrade, so other sites cannot ride on the cookie. No Origin (curl, scripts) is allowed.
 */
export function registerRealtimeRoutes(app: FastifyInstance, ctx: AppContext): void {
  const users = new WeakMap<FastifyRequest, UserRow | null>();
  const preValidation = async (req: FastifyRequest, reply: FastifyReply) => {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== ctx.config.webOrigin) {
      return reply
        .code(403)
        .send({ error: { code: "forbidden", message: "Anslutningen kommer från en otillåten webbplats." } });
    }
    // Resolved before the upgrade, so the handler below can subscribe without awaiting anything.
    users.set(req, await userFromToken(ctx, sessionToken(ctx, req)));
  };
  // Synchronous on purpose: the socket is subscribed in the same tick as the upgrade completes,
  // before the client can see "open", and before "hello". A client that fetches state after
  // "hello" (or even after "open") cannot miss an event.
  app.get("/ws", { websocket: true, preValidation }, (socket, req) => {
    const user = users.get(req) ?? null;
    if (!user) {
      socket.close(4401, "Inte inloggad");
      return;
    }
    const token = sessionToken(ctx, req);
    const remove = ctx.realtime.add(user.id, socket, token ? sessionKey(token) : undefined);
    socket.on("close", remove);
    socket.send(JSON.stringify({ type: "hello", userId: user.id }));
  });
}
