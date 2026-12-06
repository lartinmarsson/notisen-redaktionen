import {
  type ApprovalResponse,
  ApprovalsQuerySchema,
  type ApprovalsResponse,
  DecideApprovalRequestSchema,
} from "@redaktionen/shared";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { paramId, parse } from "../lib/validate.js";
import { decideApproval, listOwnApprovals, loadApprovalFor } from "../services/approvals.js";
import { toApproval } from "../services/serialize.js";

export function registerApprovalRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get("/approvals", async (req): Promise<ApprovalsResponse> => {
    const user = requireUser(req);
    const q = parse(ApprovalsQuerySchema, req.query);
    return { approvals: (await listOwnApprovals(ctx, user, q)).map(toApproval) };
  });

  app.get("/approvals/:id", async (req): Promise<ApprovalResponse> => {
    const user = requireUser(req);
    return { approval: toApproval((await loadApprovalFor(ctx, user, paramId(req.params, "Godkännandet"))).row) };
  });

  app.post("/approvals/:id/decision", async (req): Promise<ApprovalResponse> => {
    const user = requireUser(req);
    const body = parse(DecideApprovalRequestSchema, req.body);
    const approval = await decideApproval(ctx, user, paramId(req.params, "Godkännandet"), body);
    return { approval: toApproval(approval) };
  });
}
