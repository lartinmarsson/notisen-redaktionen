import { CreateUserRequestSchema } from "@redaktionen/shared";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { configFromEnv, loadDotEnv } from "../config.js";
import { createDatabase } from "../db/client.js";
import { users } from "../db/schema.js";
import { logActivity } from "../services/activity.js";
import { createUser } from "../services/users.js";

/**
 * M7: people from the command line, for the first admin and for getting back in when no admin can sign in.
 * `pnpm --filter hub user add <e-post> "<Namn>" [--admin]`, `user admin <e-post>`, `user list`
 * (in the image: `node dist/user.js …`). Everything else is done by an admin in the app (/admin/users).
 */
loadDotEnv();
const config = configFromEnv();
const [command, ...args] = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const rest = args.filter((a) => !a.startsWith("--"));

const USAGE = `Användning:
  user add <e-post> "<Namn>" [--admin]   lägg till en person (--admin: som admin)
  user admin <e-post>                     gör en person till admin och återaktivera hen
  user list                               visa alla personer`;

const database = createDatabase(config.databaseUrl);
const { db } = database;
try {
  if (command === "add" && rest.length >= 2) {
    const input = CreateUserRequestSchema.safeParse({
      email: rest[0],
      name: rest.slice(1).join(" "),
      role: flags.has("--admin") ? "admin" : "member",
    });
    if (!input.success) throw new Error(input.error.issues.map((i) => i.message).join("; "));
    const row = await createUser(db, input.data, null);
    console.log(`Lade till ${row.name} <${row.email}> som ${row.role === "admin" ? "admin" : "medlem"}.`);
  } else if (command === "admin" && rest.length === 1) {
    const email = rest[0]!.trim().toLowerCase();
    const [row] = await db
      .update(users)
      .set({ role: "admin", deactivatedAt: null })
      .where(sql`lower(${users.email}) = ${email}`)
      .returning();
    if (!row) {
      console.error(`Ingen person har e-postadressen ${email}.`);
      process.exitCode = 1;
    } else {
      await logActivity(db, {
        actorType: "system",
        type: "user.updated",
        objectType: "user",
        objectId: row.id,
        ownerId: row.id,
        payload: { fields: ["role"], role: "admin", via: "cli" },
      });
      console.log(`${row.name} <${row.email}> är nu admin och aktiv.`);
    }
  } else if (command === "list") {
    const rows = await db.select().from(users).orderBy(asc(users.name));
    for (const u of rows) {
      console.log(`${u.email}\t${u.name}\t${u.role}${u.deactivatedAt ? "\tavstängd" : ""}${u.googleSub ? "\tgoogle" : ""}`);
    }
    const [{ n } = { n: 0 }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(users)
      .where(and(eq(users.role, "admin"), isNull(users.deactivatedAt)));
    console.log(`${rows.length} personer, ${n} aktiva admins.`);
  } else {
    console.log(USAGE);
    process.exitCode = command ? 1 : 0;
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await database.close();
}
