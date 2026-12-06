import { createReadStream } from "node:fs";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { WorkspaceFileQuerySchema, type WorkspaceFileResponse, WorkspaceQuerySchema, type WorkspaceResponse } from "@redaktionen/shared";
import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/sessions.js";
import type { AppContext } from "../context.js";
import { checkRoom, workspaceFullMessage } from "../files/quota.js";
import { displayPath, entryOf, resolveForApi, rootOf, servedAs } from "../files/workspace.js";
import { AppError, badRequest, notFound } from "../lib/errors.js";
import { parse } from "../lib/validate.js";

/**
 * V-07: a person's own workspace (shared by their bots). Upload a file, list a folder, open a
 * file. Always the requester's own workspace: no route reaches another person's.
 */
export function registerWorkspaceRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { config } = ctx;

  // Uploads come as raw bytes.
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

  app.get("/workspace", async (req): Promise<WorkspaceResponse> => {
    const user = requireUser(req);
    const q = parse(WorkspaceQuerySchema, req.query);
    const root = await rootOf(config.dataDir, user.id);
    const dir = await resolveForApi(root, q.path ?? "");
    const s = await stat(dir).catch(() => null);
    if (!s || !s.isDirectory()) throw notFound("Mappen");
    const names = await readdir(dir);
    const entries = (await Promise.all(names.map((n) => entryOf(root, path.join(dir, n)).catch(() => null)))).filter((e) => e !== null);
    entries.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, "sv") : a.isDir ? -1 : 1));
    return { path: displayPath(root, dir), entries };
  });

  app.put("/workspace/file", { bodyLimit: config.workspace.uploadMaxBytes }, async (req, reply): Promise<WorkspaceFileResponse> => {
    const user = requireUser(req);
    const q = parse(WorkspaceFileQuerySchema, req.query);
    if (!Buffer.isBuffer(req.body)) throw badRequest("Skicka filens innehåll med Content-Type application/octet-stream.");
    const root = await rootOf(config.dataDir, user.id);
    const file = await resolveForApi(root, q.path);
    if (file === root) throw badRequest("Ange ett filnamn.");
    const existing = await stat(file).catch(() => null);
    if (existing?.isDirectory()) throw badRequest("Det finns redan en mapp med det namnet.");
    const room = await checkRoom(config.dataDir, user.id, config.workspace.maxTotalBytes, req.body.length, existing?.size ?? 0);
    if (!room.ok) throw new AppError(413, "workspace_full", workspaceFullMessage(room.used, req.body.length, room.limit));
    await mkdir(path.dirname(file), { recursive: true });
    // Resolve again now that the folders exist (a symlink could have been created meanwhile).
    await resolveForApi(root, q.path);
    await writeFile(file, req.body);
    reply.code(201);
    return { file: await entryOf(root, file) };
  });

  app.get("/workspace/file", async (req, reply) => {
    const user = requireUser(req);
    const q = parse(WorkspaceFileQuerySchema, req.query);
    const root = await rootOf(config.dataDir, user.id);
    const file = await resolveForApi(root, q.path);
    const s = await stat(file).catch(() => null);
    if (!s || !s.isFile()) throw notFound("Filen");
    const name = path.basename(file);
    const how = servedAs(name);
    const inline = q.inline === "1" && how.inline;
    reply
      .header("content-type", inline ? how.mime : how.mime.startsWith("text/") ? "text/plain; charset=utf-8" : how.mime)
      .header("content-length", String(s.size))
      .header("content-disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`)
      .header("x-content-type-options", "nosniff")
      // Nothing served from a workspace may run script on the hub's origin.
      .header("content-security-policy", "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'")
      .header("cache-control", "private, no-store");
    return reply.send(createReadStream(file));
  });
}
