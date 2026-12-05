import type { Db } from "../db/client.js";
import { outbox } from "../db/schema.js";

export interface OutgoingEmail {
  userId: string;
  botId: string | null;
  runId: string | null;
  to: string;
  subject: string;
  body: string;
}

/**
 * How mail leaves the system. Only `dev-outbox` exists today; an SMTP or Gmail transport
 * implements the same interface and is selected with EMAIL_TRANSPORT.
 */
export interface EmailTransport {
  readonly name: string;
  send(mail: OutgoingEmail): Promise<{ id: string }>;
}

/** Stores mail in the `outbox` table instead of sending it (GET /dev/outbox shows it). */
export class DevOutboxTransport implements EmailTransport {
  readonly name = "dev-outbox";

  constructor(private readonly db: Db) {}

  async send(mail: OutgoingEmail): Promise<{ id: string }> {
    const [row] = await this.db
      .insert(outbox)
      .values({ ...mail, transport: this.name })
      .returning({ id: outbox.id });
    return { id: row!.id };
  }
}

export function createEmailTransport(name: "dev-outbox", db: Db): EmailTransport {
  switch (name) {
    case "dev-outbox":
      return new DevOutboxTransport(db);
  }
}
