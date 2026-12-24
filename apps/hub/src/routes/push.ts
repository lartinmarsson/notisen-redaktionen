import {
  type OkResponse,
  type PushDeviceResponse,
  type PushDevicesResponse,
  type PushPublicKeyResponse,
  PushSubscribeRequestSchema,
  type PushTestResponse,
  PushUnsubscribeRequestSchema,
} from "@redaktionen/shared";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { paramId, parse } from "../lib/validate.js";

/** N-01: web push. Everyone manages only their own devices. */
export function registerPushRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { push } = ctx;

  app.get("/push/public-key", async (req): Promise<PushPublicKeyResponse> => {
    requireUser(req);
    return { publicKey: await push.publicKey() };
  });

  app.post("/push/subscribe", async (req): Promise<PushDeviceResponse> => {
    const user = requireUser(req);
    const body = parse(PushSubscribeRequestSchema, req.body);
    return { device: await push.subscribe(user.id, body, req.headers["user-agent"]) };
  });

  app.post("/push/status", async (req): Promise<{ deviceId: string | null }> => {
    const user = requireUser(req);
    const body = parse(PushSubscribeRequestSchema, req.body);
    return { deviceId: await push.subscriptionId(user.id, body) };
  });

  app.delete("/push/subscribe", async (req): Promise<OkResponse> => {
    const user = requireUser(req);
    await push.unsubscribe(user.id, parse(PushUnsubscribeRequestSchema, req.body).endpoint);
    return { ok: true };
  });

  app.get("/push/devices", async (req): Promise<PushDevicesResponse> => ({ devices: await push.devices(requireUser(req).id) }));

  app.delete("/push/devices/:id", async (req): Promise<OkResponse> => {
    const user = requireUser(req);
    await push.removeDevice(user.id, paramId(req.params, "Enheten"));
    return { ok: true };
  });

  app.post("/push/test", async (req): Promise<PushTestResponse> => push.test(requireUser(req).id));

  app.post("/push/devices/:id/test", async (req): Promise<PushTestResponse> => {
    const user = requireUser(req);
    return push.test(user.id, paramId(req.params, "Enheten"));
  });
}
