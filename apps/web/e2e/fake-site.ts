import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { SITE_PORT } from "./env";

/**
 * A small web site for the browser tests, on a fixed loopback origin that the e2e hub lets its
 * browser reach (BROWSER_TEST_ALLOW_ORIGINS in e2e/start-hub.sh): a start page with links, a
 * contact form, and a login page. It records what was posted, so a test can see exactly what was
 * typed or filled in.
 */
export { SITE_PORT };
export const SITE_HOST = "localhost";
export const SITE = `http://${SITE_HOST}:${SITE_PORT}`;
/** As the hub names a site: host and port. */
export const SITE_DOMAIN = `${SITE_HOST}:${SITE_PORT}`;

export type Posted = { path: string; fields: Record<string, string> };

const page = (title: string, body: string) =>
  `<!doctype html><html lang="sv"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px system-ui,sans-serif;margin:24px;max-width:640px}label{display:block;margin:12px 0 4px}input,textarea{font:inherit;padding:6px;width:320px}button{font:inherit;margin-top:12px;padding:6px 14px}</style>
</head><body>${body}</body></html>`;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export class FakeSite {
  readonly posted: Posted[] = [];
  private server!: http.Server;
  private readonly sockets = new Set<Socket>();

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => void this.handle(req, res));
    this.server.on("connection", (s) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(SITE_PORT, "127.0.0.1", () => resolve());
    });
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async body(req: IncomingMessage): Promise<Record<string, string>> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", SITE);
    const send = (html: string, status = 200, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers });
      res.end(html);
    };
    const user = /(?:^|;\s*)konto=([^;]+)/.exec(req.headers.cookie ?? "")?.[1];
    if (req.method === "POST") {
      const fields = await this.body(req);
      this.posted.push({ path: url.pathname, fields });
      if (url.pathname === "/kontakt") {
        send(page("Tack", `<h1>Tack!</h1><p id="tack">Vi fick ditt meddelande, ${esc(fields.namn ?? "")}.</p><p><a href="/">Till startsidan</a></p>`));
        return;
      }
      if (url.pathname === "/logga-in") {
        res.writeHead(303, { location: "/konto", "set-cookie": `konto=${encodeURIComponent(fields.anvandare ?? "")}; Path=/; HttpOnly` });
        res.end();
        return;
      }
    }
    switch (url.pathname) {
      case "/":
        send(
          page(
            "Testsajten",
            `<h1>Testsajten</h1><p>En sajt för proven.</p>
<nav><ul><li><a href="/nyheter">Nyheter</a></li><li><a href="/kontakt">Kontakt</a></li><li><a href="/logga-in">Logga in</a></li></ul></nav>`,
          ),
        );
        return;
      case "/nyheter":
        send(page("Nyheter", `<h1>Nyheter</h1><p id="nyhet">Kommunen bygger en ny bro.</p><p><a href="/">Till startsidan</a></p>`));
        return;
      case "/kontakt":
        send(
          page(
            "Kontakt",
            `<h1>Kontakt</h1><form method="post" action="/kontakt">
<label for="namn">Namn</label><input id="namn" name="namn" type="text">
<label for="meddelande">Meddelande</label><textarea id="meddelande" name="meddelande" rows="3"></textarea>
<button type="submit">Skicka</button></form>`,
          ),
        );
        return;
      case "/logga-in":
        send(
          page(
            "Logga in",
            `<h1>Logga in</h1><form method="post" action="/logga-in">
<label for="anvandare">Användarnamn</label><input id="anvandare" name="anvandare" type="text" autocomplete="username">
<label for="losenord">Lösenord</label><input id="losenord" name="losenord" type="password" autocomplete="current-password">
<button type="submit">Logga in</button></form>`,
          ),
        );
        return;
      case "/konto":
        send(
          user
            ? page("Konto", `<h1>Ditt konto</h1><p id="inloggad">Inloggad som ${esc(decodeURIComponent(user))}.</p>`)
            : page("Konto", `<h1>Inte inloggad</h1><p><a href="/logga-in">Logga in</a></p>`),
        );
        return;
      default:
        send(page("Hittades inte", "<h1>Sidan finns inte</h1>"), 404);
    }
  }
}
