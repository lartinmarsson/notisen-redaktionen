import { z } from "zod";
import { TimestampSchema } from "./common.js";

/**
 * Files (V-07, milestone 5). A person's files live in their workspace (/workspace, shared by all
 * of their bots). A person uploads a file to it and attaches it to a message; a bot creates files
 * there (write_file, run_code) and hands one over in the thread with share_file. Files open from
 * the thread through GET /workspace/file – only for the workspace's owner.
 */

/** A file attached to a message: a path in the message's bot owner's workspace. */
export const MessageFileSchema = z.object({
  /** "/workspace/…" */
  path: z.string(),
  name: z.string(),
  /** Bytes when attached. */
  size: z.number().int(),
});
export type MessageFile = z.infer<typeof MessageFileSchema>;

export const WorkspaceEntrySchema = z.object({
  /** "/workspace/…" */
  path: z.string(),
  name: z.string(),
  isDir: z.boolean(),
  /** Bytes; 0 for a folder. */
  size: z.number().int(),
  updatedAt: TimestampSchema,
});
export type WorkspaceEntry = z.infer<typeof WorkspaceEntrySchema>;

/** GET /workspace?path= — a folder's entries (folders first, then by name). */
export const WorkspaceQuerySchema = z.object({ path: z.string().max(500).optional() });
export type WorkspaceQuery = z.infer<typeof WorkspaceQuerySchema>;
export const WorkspaceResponseSchema = z.object({ path: z.string(), entries: z.array(WorkspaceEntrySchema) });
export type WorkspaceResponse = z.infer<typeof WorkspaceResponseSchema>;

/**
 * PUT /workspace/file?path= — body: the file's bytes (Content-Type application/octet-stream),
 * at most WORKSPACE_UPLOAD_MAX_BYTES (413 above). Creates folders; replaces an existing file.
 * 201 { file }. GET /workspace/file?path= returns the bytes (attachment; images, PDF and plain
 * text inline with ?inline=1).
 */
export const WorkspaceFileQuerySchema = z.object({ path: z.string().min(1).max(500), inline: z.enum(["0", "1"]).optional() });
export type WorkspaceFileQuery = z.infer<typeof WorkspaceFileQuerySchema>;
export const WorkspaceFileResponseSchema = z.object({ file: WorkspaceEntrySchema });
export type WorkspaceFileResponse = z.infer<typeof WorkspaceFileResponseSchema>;
