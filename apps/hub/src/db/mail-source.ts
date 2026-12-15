import { sql } from "drizzle-orm";
import { runs } from "./schema.js";

// For pre-migration runs, only inspect the indexed calls of the specific
// replayed run. No bulk rewrite or inspection of message bodies at deploy.
export const runReadMail = sql<boolean>`coalesce(${runs.untrustedMail}, exists (
  select 1 from tool_calls as mc
  left join connectors as mail_app on mail_app.id = mc.connector_id
  where mc.run_id = "runs"."id" and mc.outcome = 'ok'
    and (mc.tool = 'gmail_get_attachments'
      or (mail_app.kind = 'remote' and mail_app.url ~* '^https://gmailmcp[.]googleapis[.]com(:443)?(/|$)'))
))`;
