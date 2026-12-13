import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A small web site on loopback for the browser tests, and a second loopback server ("intern")
 * that the browser must never reach (it counts every hit).
 */
export interface FakeSite {
  origin: string;
  /** The same site under another host name (another domain for site rules). */
  altOrigin: string;
  internOrigin: string;
  internHits: string[];
  /** The password the login form accepts. */
  password: string;
  close(): Promise<void>;
}

const page = (title: string, body: string) =>
  `<!doctype html><html lang="sv"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

export async function startFakeSite(password = "Pw-Unik-7x9q2"): Promise<FakeSite> {
  const internHits: string[] = [];
  const intern = http.createServer((req, res) => {
    internHits.push(req.url ?? "");
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("intern hemlighet");
  });
  await new Promise<void>((r) => intern.listen(0, "127.0.0.1", r));
  const internOrigin = `http://127.0.0.1:${(intern.address() as AddressInfo).port}`;

  const site = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const cookies = req.headers.cookie ?? "";
    const html = (title: string, body: string, headers: Record<string, string> = {}) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...headers });
      res.end(page(title, body));
    };
    switch (url.pathname) {
      case "/":
        return html(
          "Testsajt",
          `<h1>Välkommen</h1><p>Det här är testsajten.</p>
           <button onclick="this.textContent='Hej på dig'">Säg hej</button>
           <input aria-label="Sök" value="förifyllt">
           <a href="/login">Logga in</a>
           <button>Öppna BankID</button>
           <input type="file" aria-label="Bifoga fil">`,
        );
      case "/bank":
        return html(
          "Banken",
          `<h1>Konton</h1>
           <button>Överför pengar</button>
           <input aria-label="Nytt lösenord">
           <button>Visa saldo</button>`,
        );
      case "/login":
        return html(
          "Logga in",
          `<h1>Logga in</h1><form method="post" action="/login">
             <input name="user" aria-label="Användarnamn" autocomplete="username" autofocus>
             <input name="pass" type="password" aria-label="Lösenord" autocomplete="current-password">
             <button type="submit">Logga in</button></form>`,
        );
      case "/konto": {
        const who = /session=([^;]+)/.exec(cookies)?.[1];
        if (!who) {
          res.writeHead(302, { location: "/login" });
          return res.end();
        }
        // A careless page echoing the password (the hub must scrub it).
        return html("Konto", `<h1>Inloggad som ${decodeURIComponent(who)}</h1><p>Ditt lösenord är ${password}</p>`);
      }
      case "/set-cookie":
        return html("Kaka", "<p>Satt en kaka.</p>", { "set-cookie": "besok=1; Path=/; Max-Age=86400" });
      case "/cookie":
        return html("Kakor", `<p>Kakor: [${cookies.replace(/[<>]/g, "")}]</p>`);
      case "/redirect-private":
        res.writeHead(302, { location: `${internOrigin}/via-redirect` });
        return res.end();
      case "/subresource":
        return html(
          "Delresurser",
          `<p>Bilder och anrop.</p><img src="${internOrigin}/img.png"><script>
             fetch("${internOrigin}/fetch").catch(()=>{}); fetch("http://169.254.169.254/latest/meta-data").catch(()=>{});
           </script>`,
        );
      case "/mask":
        return html(
          "Mask",
          `<style>body{margin:0}input{position:fixed;inset:0;width:100vw;height:100vh;background:#ff0000;color:#ff0000;border:0;font-size:200px}</style>
           <input aria-label="Stort" value="SYNLIGT">`,
        );
      case "/lang":
        return html(
          "Lång sida",
          Array.from({ length: 300 }, (_, i) => `<p>Stycke ${i + 1}: ${"text på sidan ".repeat(8)}</p>`).join("") +
            `<a href="/cookie">Sista länken</a>`,
        );
      default:
        res.writeHead(404, { "content-type": "text/plain" });
        return res.end("finns inte");
    }
  });
  site.on("request", (req, res) => {
    if (req.method === "POST" && req.url === "/login") {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        const form = new URLSearchParams(body);
        if (form.get("pass") === password) {
          res.writeHead(302, { location: "/konto", "set-cookie": `session=${encodeURIComponent(form.get("user") ?? "")}; Path=/; Max-Age=86400` });
        } else {
          res.writeHead(302, { location: "/login?fel=1" });
        }
        res.end();
      });
    }
  });
  // POST /login is answered by the second listener above; keep the first from answering it.
  const listeners = site.listeners("request") as ((req: http.IncomingMessage, res: http.ServerResponse) => void)[];
  site.removeAllListeners("request");
  site.on("request", (req, res) => (req.method === "POST" ? listeners[1]!(req, res) : listeners[0]!(req, res)));
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const port = (site.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    altOrigin: `http://localhost:${port}`,
    internOrigin,
    internHits,
    password,
    async close() {
      site.closeAllConnections();
      intern.closeAllConnections();
      await Promise.all([new Promise((r) => site.close(r)), new Promise((r) => intern.close(r))]);
    },
  };
}
