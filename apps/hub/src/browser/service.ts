import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import type { BrowserLiveClientMessage, BrowserLiveServerMessage, BrowserProfileStatus, BrowserQueueEntry } from "@redaktionen/shared";
import { inArray } from "drizzle-orm";
import { type BrowserContext, type CDPSession, chromium, type Frame, type Locator, type Page, type Request } from "playwright-core";
import type { AppContext } from "../context.js";
import { browserBlockedDomains, runs } from "../db/schema.js";
import { ToolError, ToolRefusal } from "../gateway/types.js";
import { conflict } from "../lib/errors.js";
import { type HubAddress, BrowserNetLock } from "./net.js";
import {
  CARD_MASK_SELECTOR,
  cookieOnSite,
  domainOf,
  indexRefs,
  MAX_READ_CHARS,
  maskFieldValues,
  MODEL_MASK_SELECTOR,
  readParts,
  REF_PATTERN,
  type RefInfo,
  scrubSecrets,
  siteKeyOf,
  siteMatches,
} from "./page.js";

const VIEWPORT = { width: 1280, height: 800 };
/** After a failed launch the profile waits this long before trying again (a missing Chromium is permanent). */
export const LAUNCH_RETRY_MS = 60_000;
/** Pages already given their listeners (a page can reach setupPage both from launch and from the context event). */
const SET_UP = new WeakSet<Page>();
const ACTIVE = ["queued", "running", "waiting_approval"];
/** "Logga ut från sajt": every kind of site storage CDP's Storage.clearDataForOrigin knows, except cookies. */
const SITE_STORAGE_TYPES = "file_systems,indexeddb,local_storage,shader_cache,websql,service_workers,cache_storage,interest_groups,shared_storage,storage_buckets";

export interface BrowserHolder {
  runId: string;
  botId: string;
  botName: string;
}

/** Someone watching the live view (W-03). */
export interface LiveViewer {
  send(msg: BrowserLiveServerMessage): void;
}

export interface LiveHandle {
  input(msg: BrowserLiveClientMessage): Promise<void>;
  close(): void;
}

/** What a read returns (already masked and scrubbed). */
export interface PageRead {
  url: string;
  title: string;
  /** One part of the page's text. */
  text: string;
  /** Which part this is (from 1), and how many there are. */
  part: number;
  parts: number;
  /** A visible password field: the page asks for a login. */
  loginForm: boolean;
}

/**
 * The browser behind an interface (milestone 5): one persistent profile per person, started on
 * first use and closed when idle; one task at a time per profile, others wait in line.
 * PlaywrightBrowserService is the implementation (Chromium via playwright-core).
 */
export interface BrowserService {
  /** null when the browser can be used; otherwise a Swedish reason (no Chromium …). */
  unavailableReason(): string | null;
  status(ownerId: string): BrowserProfileStatus;
  /** Waits (in line) until the run holds the owner's profile, then returns a session on it. */
  acquire(ownerId: string, holder: BrowserHolder, signal: AbortSignal, onWait?: (line: string) => void): Promise<BrowserSession>;
  /** A run ended: it no longer holds or waits for any profile. */
  runEnded(runId: string): void;
  /** The network lock's verdict for an address (null: allowed). */
  checkUrl(url: string): Promise<string | null>;
  /** Scrubs passwords the vault filled for this person from any text. */
  scrub(ownerId: string, text: string): string;
  rememberSecret(ownerId: string, secret: string): void;
  openLive(ownerId: string, userId: string, viewer: LiveViewer): Promise<LiveHandle>;
  refreshBlockedDomains(): Promise<void>;
  /**
   * M8 step C (G-08): "Logga ut från sajten" — clears the site's cookies and storage in the owner's profile (the
   * site key, see siteKeyOf). Starts the browser for it when the profile exists on disk but is closed.
   */
  clearSite(ownerId: string, siteKey: string): Promise<void>;
  /** M8 step C: "Återställ webbläsaren" — closes the browser and deletes the whole profile from disk. 409 while a bot uses it. */
  resetProfile(ownerId: string): Promise<void>;
  shutdown(): Promise<void>;
}

interface Waiter extends BrowserQueueEntry {
  grant: () => void;
}

class Profile {
  context: BrowserContext | null = null;
  page: Page | null = null;
  launching: Promise<void> | null = null;
  holder: (BrowserQueueEntry & { runId: string }) | null = null;
  queue: Waiter[] = [];
  /** The live-view socket that has taken over (null: the bots may act). */
  takeoverBy: object | null = null;
  takeoverWaiters: (() => void)[] = [];
  viewers = new Map<object, LiveViewer>();
  cdp: CDPSession | null = null;
  refs = new Map<string, RefInfo>();
  blocked: { host: string; reason: string; at: number }[] = [];
  secrets = new Set<string>();
  idleTimer: NodeJS.Timeout | null = null;
  /** The live view's last focus message, and when focus was last checked. */
  focus: { editable: boolean; password: boolean } | null = null;
  focusCheckedAt = 0;
  focusChecking = false;
  /** The last failed launch: the profile is unavailable until launchRetryMs has passed. */
  launchFailure: { message: string; at: number } | null = null;
  constructor(readonly ownerId: string) {}
}

export class PlaywrightBrowserService implements BrowserService {
  private readonly profiles = new Map<string, Profile>();
  private readonly net: BrowserNetLock;
  private blockedDomains = new Set<string>();
  private blockedLoaded = false;
  private executable: string | null | undefined;
  /** How long a profile waits after a failed launch (tests shorten it). */
  launchRetryMs = LAUNCH_RETRY_MS;
  private closing = false;

  constructor(
    private readonly app: AppContext,
    hubAddress: () => HubAddress,
  ) {
    this.net = new BrowserNetLock({
      testAllowOrigins: app.config.browser.testAllowOrigins,
      hubAddress,
      blockedDomains: () => this.blockedDomains,
      onBlocked: (key, host, reason) => {
        const p = this.profiles.get(key);
        if (!p) return;
        p.blocked.push({ host, reason, at: Date.now() });
        if (p.blocked.length > 20) p.blocked.shift();
      },
    });
  }

  private executablePath(): string | null {
    if (this.executable !== undefined) return this.executable;
    let p = this.app.config.browser.executablePath;
    if (!p) {
      try {
        p = chromium.executablePath();
      } catch {
        p = null;
      }
    }
    this.executable = p && existsSync(p) ? p : null;
    return this.executable;
  }

  /** Only a missing Chromium makes the browser unavailable for everyone; a failed launch is per profile (launchCooldown). */
  unavailableReason(): string | null {
    if (!this.executablePath()) {
      const configured = this.app.config.browser.executablePath;
      return configured
        ? `Webbläsaren finns inte på hubben: ingen Chromium på ${configured} (BROWSER_EXECUTABLE_PATH).`
        : "Webbläsaren finns inte på hubben: ingen Chromium hittades. Ange sökvägen i BROWSER_EXECUTABLE_PATH.";
    }
    return null;
  }

  /** The profile's last launch failed less than launchRetryMs ago: why, and when it tries again. */
  private launchCooldown(p: Profile): string | null {
    const f = p.launchFailure;
    if (!f) return null;
    const left = f.at + this.launchRetryMs - Date.now();
    if (left <= 0) return null;
    return `${f.message} Nytt försök om ${Math.max(1, Math.ceil(left / 1000))} sekunder.`;
  }

  private profile(ownerId: string): Profile {
    let p = this.profiles.get(ownerId);
    if (!p) {
      p = new Profile(ownerId);
      this.profiles.set(ownerId, p);
    }
    return p;
  }

  status(ownerId: string): BrowserProfileStatus {
    const p = this.profiles.get(ownerId);
    const reason = this.unavailableReason() ?? (p ? this.launchCooldown(p) : null);
    const entry = (e: BrowserQueueEntry): BrowserQueueEntry => ({ botId: e.botId, botName: e.botName, runId: e.runId, since: e.since });
    return {
      available: reason === null,
      unavailableReason: reason,
      state: !p?.context ? "closed" : p.holder ? "busy" : "idle",
      holder: p?.holder ? entry(p.holder) : null,
      queue: (p?.queue ?? []).map(entry),
      url: p?.page && !p.page.isClosed() ? p.page.url() : null,
      takeover: !!p?.takeoverBy,
      viewers: p?.viewers.size ?? 0,
    };
  }

  private publish(p: Profile): void {
    const browser = this.status(p.ownerId);
    this.app.realtime.toUser(p.ownerId, { type: "browser.updated", browser });
    for (const [key, v] of p.viewers) safeSend(v, { type: "status", browser, controlling: p.takeoverBy === key });
  }

  async checkUrl(url: string): Promise<string | null> {
    await this.loadBlocked();
    return this.net.checkUrl(url);
  }

  scrub(ownerId: string, text: string): string {
    const p = this.profiles.get(ownerId);
    return p && p.secrets.size ? scrubSecrets(text, p.secrets) : text;
  }

  rememberSecret(ownerId: string, secret: string): void {
    this.profile(ownerId).secrets.add(secret);
  }

  /** Vault fills only over https; the tests' own loopback origins (BROWSER_TEST_ALLOW_ORIGINS) are the exception. */
  secureForSecrets(url: string): boolean {
    try {
      const u = new URL(url);
      return u.protocol === "https:" || this.app.config.browser.testAllowOrigins.includes(u.origin);
    } catch {
      return false;
    }
  }

  async refreshBlockedDomains(): Promise<void> {
    const rows = await this.app.db.select({ domain: browserBlockedDomains.domain }).from(browserBlockedDomains);
    this.blockedDomains = new Set(rows.map((r) => r.domain.toLowerCase()));
    this.blockedLoaded = true;
  }

  private async loadBlocked(): Promise<void> {
    if (!this.blockedLoaded) await this.refreshBlockedDomains();
  }

  // ------------------------------------------------------------------ the queue

  async acquire(ownerId: string, holder: BrowserHolder, signal: AbortSignal, onWait?: (line: string) => void): Promise<BrowserSession> {
    const reason = this.unavailableReason();
    if (reason) throw new ToolError(reason, { code: "browser_unavailable" });
    const p = this.profile(ownerId);
    const cooling = this.launchCooldown(p);
    if (cooling) throw new ToolError(cooling, { code: "browser_unavailable" });
    if (p.holder?.runId !== holder.runId) {
      // Free the profile if its holder's run has already ended (e.g. stopped while parked).
      if (p.holder && !(await this.runActive(p.holder.runId))) this.releaseHolder(p);
      if (!p.holder && p.queue.length === 0) {
        p.holder = { ...holder, since: new Date().toISOString() };
        this.publish(p);
      } else {
        await this.wait(p, holder, signal, onWait);
      }
    }
    await this.ensureLaunched(p);
    this.touch(p);
    return new BrowserSession(this, p, holder.runId);
  }

  private wait(p: Profile, holder: BrowserHolder, signal: AbortSignal, onWait?: (line: string) => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        clearInterval(stale);
        signal.removeEventListener("abort", onAbort);
        p.queue = p.queue.filter((w) => w !== waiter);
        this.publish(p);
      };
      const waiter: Waiter = {
        ...holder,
        since: new Date().toISOString(),
        grant: () => {
          cleanup();
          resolve();
        },
      };
      const onAbort = () => {
        cleanup();
        reject(signal.reason);
      };
      const timeout = setTimeout(() => {
        cleanup();
        const minutes = Math.round(this.app.config.browser.queueTimeoutMs / 60_000);
        reject(
          new ToolError(`Webbläsaren var upptagen av ${p.holder?.botName ?? "en annan bot"} i mer än ${minutes} minuter. Försök igen senare.`, {
            code: "browser_busy",
          }),
        );
      }, this.app.config.browser.queueTimeoutMs);
      const stale = setInterval(() => {
        const h = p.holder;
        if (h) void this.runActive(h.runId).then((active) => !active && p.holder === h && this.releaseHolder(p));
      }, this.app.config.browser.staleCheckMs);
      signal.addEventListener("abort", onAbort, { once: true });
      p.queue.push(waiter);
      onWait?.(`Väntar på webbläsaren – ${p.holder?.botName ?? "en annan bot"} använder den (plats ${p.queue.length} i kön)`);
      this.publish(p);
    });
  }

  private async runActive(runId: string): Promise<boolean> {
    const [row] = await this.app.db
      .select({ status: runs.status })
      .from(runs)
      .where(inArray(runs.id, [runId]));
    return !!row && ACTIVE.includes(row.status);
  }

  private releaseHolder(p: Profile): void {
    p.holder = null;
    const next = p.queue[0];
    if (next) {
      p.holder = { botId: next.botId, botName: next.botName, runId: next.runId, since: new Date().toISOString() };
      next.grant();
    } else {
      this.publish(p);
    }
    this.touch(p);
  }

  runEnded(runId: string): void {
    for (const p of this.profiles.values()) {
      if (p.holder?.runId === runId) this.releaseHolder(p);
    }
  }

  // ------------------------------------------------------------------ the browser process

  private async ensureLaunched(p: Profile): Promise<void> {
    if (p.context && p.page && !p.page.isClosed()) return;
    if (!p.launching) {
      p.launching = this.launch(p).finally(() => {
        p.launching = null;
      });
    }
    await p.launching;
  }

  private async launch(p: Profile): Promise<void> {
    if (this.closing) throw new ToolError("Hubben stängs; webbläsaren startas inte.", { code: "browser_unavailable" });
    if (p.context) {
      // The context is alive but its page was closed: open a new one.
      p.page = p.context.pages().find((pg) => !pg.isClosed()) ?? (await p.context.newPage());
      this.setupPage(p, p.page);
      return;
    }
    await this.loadBlocked();
    await this.net.start();
    const dir = this.profileDir(p.ownerId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      const context = await chromium.launchPersistentContext(dir, {
        executablePath: this.executablePath()!,
        headless: true,
        chromiumSandbox: this.app.config.browser.sandbox,
        viewport: VIEWPORT,
        locale: "sv-SE",
        timezoneId: "Europe/Stockholm",
        acceptDownloads: false,
        serviceWorkers: "block",
        proxy: this.net.proxySettings(p.ownerId),
        args: [
          // Chromium's own DNS is off: everything goes through the proxy (the network lock).
          "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
          "--disable-background-networking",
          "--disable-component-update",
          "--disable-sync",
          "--no-pings",
          "--disable-dev-shm-usage",
          "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
          "--webrtc-ip-handling-policy=disable_non_proxied_udp",
        ],
      });
      p.launchFailure = null;
      p.context = context;
      context.on("page", (page) => void this.adoptPage(p, page));
      context.on("close", () => {
        if (p.context !== context) return;
        p.context = null;
        p.page = null;
        p.cdp = null;
      });
      p.page = context.pages()[0] ?? (await context.newPage());
      for (const page of context.pages()) if (page !== p.page) await page.close().catch(() => undefined);
      this.setupPage(p, p.page);
      this.publish(p);
    } catch (err) {
      p.launchFailure = { message: `Webbläsaren kunde inte starta: ${(err as Error).message.split("\n")[0]}`, at: Date.now() };
      this.publish(p);
      throw new ToolError(p.launchFailure.message, { code: "browser_unavailable" });
    }
  }

  /**
   * A new page in the profile. A popup or new tab from the page the bot is on becomes the page the
   * bot and the live view see; a page opened by some other page (a background tab's popup) is
   * closed. At most two pages stay open: the current one and the one that opened it (so a sign-in
   * popup can still report back to its opener).
   */
  private async adoptPage(p: Profile, page: Page): Promise<void> {
    const opener = await page.opener().catch(() => null);
    const current = p.page && !p.page.isClosed() ? p.page : null;
    if (current && opener && opener !== current) {
      await page.close().catch(() => undefined);
      return;
    }
    if (page.isClosed()) return;
    p.page = page;
    this.setupPage(p, page);
    for (const other of page.context().pages()) {
      if (other !== page && other !== current && !other.isClosed()) await other.close().catch(() => undefined);
    }
    void this.restartScreencast(p);
    this.publish(p);
  }

  private setupPage(p: Profile, page: Page): void {
    if (SET_UP.has(page)) return;
    SET_UP.add(page);
    page.on("dialog", (d) => void d.dismiss().catch(() => undefined));
    // Uploads are off: a file chooser is swallowed and nothing is ever chosen.
    page.on("filechooser", () => undefined);
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) this.publish(p);
    });
    page.on("close", () => {
      if (p.page !== page) return;
      const other = p.context?.pages().find((pg) => !pg.isClosed());
      p.page = other ?? null;
      void this.restartScreencast(p);
    });
  }

  private touch(p: Profile): void {
    if (p.idleTimer) clearTimeout(p.idleTimer);
    p.idleTimer = setTimeout(() => void this.closeIfIdle(p), this.app.config.browser.idleMs);
    p.idleTimer.unref();
  }

  private async closeIfIdle(p: Profile): Promise<void> {
    if (p.holder || p.queue.length || p.viewers.size || !p.context) return;
    const ctx = p.context;
    p.context = null;
    p.page = null;
    p.cdp = null;
    p.refs.clear();
    await ctx.close().catch(() => undefined);
    this.publish(p);
  }

  private profileDir(ownerId: string): string {
    return path.join(this.app.config.dataDir, "browser-profiles", ownerId);
  }

  async clearSite(ownerId: string, siteKey: string): Promise<void> {
    if (!siteKey) return;
    const p = this.profile(ownerId);
    // Nothing on disk and nothing open: there is nothing to clear.
    if (!p.context && !existsSync(this.profileDir(ownerId))) return;
    await this.ensureLaunched(p);
    const context = p.context!;
    // The open page on that site goes blank first, so nothing in it writes the session back.
    if (p.page && !p.page.isClosed() && siteKeyOf(p.page.url()) && cookieOnSite(siteKeyOf(p.page.url()), siteKey)) {
      await p.page.goto("about:blank").catch(() => undefined);
      p.refs.clear();
    }
    const state = await context.storageState().catch(() => ({ cookies: [] as { domain: string }[], origins: [] as { origin: string }[] }));
    const origins = new Set<string>([`https://${siteKey}`, `http://${siteKey}`, `https://www.${siteKey}`, `http://www.${siteKey}`]);
    for (const c of state.cookies) {
      if (!cookieOnSite(c.domain, siteKey)) continue;
      const host = c.domain.replace(/^\./, "");
      origins.add(`https://${host}`);
      origins.add(`http://${host}`);
    }
    for (const o of state.origins) {
      const key = siteKeyOf(o.origin);
      if (key && cookieOnSite(key, siteKey)) origins.add(o.origin);
    }
    const escaped = siteKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    await context.clearCookies({ domain: new RegExp(`^\\.?(.*\\.)?${escaped}$`, "i") });
    const page = p.page && !p.page.isClosed() ? p.page : null;
    if (page) {
      const cdp = await context.newCDPSession(page).catch(() => null);
      if (cdp) {
        // Storage only: the cookies went above, by domain. Chromium's "cookies" type here matches by registrable
        // domain, and hosts without one (an IP address, localhost) would take every such host's cookies with it.
        for (const origin of origins) {
          await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: SITE_STORAGE_TYPES }).catch(() => undefined);
        }
        await cdp.detach().catch(() => undefined);
      }
    }
    this.touch(p);
    this.publish(p);
  }

  async resetProfile(ownerId: string): Promise<void> {
    const p = this.profile(ownerId);
    if (p.holder || p.queue.length) {
      throw conflict("Webbläsaren används av en bot just nu. Försök igen när uppdraget är klart, eller stoppa det.");
    }
    if (p.launching) await p.launching.catch(() => undefined);
    if (p.idleTimer) clearTimeout(p.idleTimer);
    const ctx = p.context;
    p.context = null;
    p.page = null;
    p.cdp = null;
    p.refs.clear();
    p.secrets.clear();
    p.blocked = [];
    if (ctx) await ctx.close().catch(() => undefined);
    rmSync(this.profileDir(ownerId), { recursive: true, force: true });
    this.publish(p);
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    const all = [...this.profiles.values()];
    for (const p of all) {
      if (p.idleTimer) clearTimeout(p.idleTimer);
      for (const w of [...p.queue]) w.grant();
      p.queue = [];
    }
    await Promise.all(
      all.map(async (p) => {
        const ctx = p.context;
        p.context = null;
        p.page = null;
        if (ctx)
          await within(
            ctx.close().catch(() => undefined),
            3000,
          );
      }),
    );
    await this.net.stop();
  }

  // ------------------------------------------------------------------ take over and live view

  /** Resolves when nobody has taken over (the bot's tools wait while the owner controls the browser). */
  async untilFree(p: Profile, signal: AbortSignal): Promise<void> {
    while (p.takeoverBy) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        p.takeoverWaiters.push(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        });
      });
    }
    signal.throwIfAborted();
  }

  private setTakeover(p: Profile, by: object | null): void {
    if (p.takeoverBy === by) return;
    p.takeoverBy = by;
    if (!by) {
      const waiters = p.takeoverWaiters;
      p.takeoverWaiters = [];
      for (const w of waiters) w();
    }
    this.publish(p);
  }

  async openLive(ownerId: string, userId: string, viewer: LiveViewer): Promise<LiveHandle> {
    const p = this.profile(ownerId);
    const key = {};
    p.viewers.set(key, viewer);
    const reason = this.unavailableReason() ?? this.launchCooldown(p);
    if (reason) {
      safeSend(viewer, { type: "error", message: reason });
    } else {
      try {
        await this.ensureLaunched(p);
        // After a restart the page is blank: open the page a pending "Logga in åt mig" is about.
        if (p.page && p.page.url() === "about:blank") {
          const url = await this.app.browserLogins.pendingUrl(ownerId);
          if (url && !(await this.checkUrl(url))) await p.page.goto(url, { timeout: 15_000 }).catch(() => undefined);
        }
        await this.restartScreencast(p);
        if (p.focus) safeSend(viewer, { type: "focus", ...p.focus });
        await this.checkFocus(p);
      } catch (err) {
        safeSend(viewer, { type: "error", message: err instanceof Error ? err.message : "Webbläsaren kunde inte starta." });
      }
    }
    this.publish(p);
    this.touch(p);
    let closed = false;
    return {
      input: async (msg) => {
        if (closed) return;
        this.touch(p);
        if (msg.type === "takeover") {
          if (msg.on && p.takeoverBy && p.takeoverBy !== key) {
            safeSend(viewer, { type: "error", message: "Webbläsaren styrs redan från en annan flik." });
            return;
          }
          const was = !!p.takeoverBy;
          this.setTakeover(p, msg.on ? key : p.takeoverBy === key ? null : p.takeoverBy);
          if (was !== !!p.takeoverBy) await this.app.browserLogins.logTakeover(userId, !!p.takeoverBy);
          return;
        }
        if (p.takeoverBy !== key) {
          safeSend(viewer, { type: "error", message: "Ta över webbläsaren först." });
          return;
        }
        const page = p.page;
        if (!page || page.isClosed()) return;
        // What the owner types is never stored, logged or given to a model; errors are not echoed.
        try {
          await liveInput(this, ownerId, page, msg, viewer);
        } catch {
          safeSend(viewer, { type: "error", message: "Det gick inte att utföra." });
        }
        await this.checkFocus(p);
      },
      close: () => {
        if (closed) return;
        closed = true;
        p.viewers.delete(key);
        if (p.takeoverBy === key) {
          this.setTakeover(p, null);
          void this.app.browserLogins.logTakeover(userId, false);
        }
        if (p.viewers.size === 0) void this.stopScreencast(p);
        this.publish(p);
        this.touch(p);
      },
    };
  }

  private async stopScreencast(p: Profile): Promise<void> {
    const cdp = p.cdp;
    p.cdp = null;
    if (cdp) {
      await cdp.send("Page.stopScreencast").catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    }
  }

  private async restartScreencast(p: Profile): Promise<void> {
    await this.stopScreencast(p);
    const page = p.page;
    if (!page || page.isClosed() || p.viewers.size === 0 || !p.context) return;
    const cdp = await p.context.newCDPSession(page);
    p.cdp = cdp;
    cdp.on("Page.screencastFrame", (f: { data: string; sessionId: number; metadata: { deviceWidth?: number; deviceHeight?: number } }) => {
      void cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => undefined);
      if (p.cdp !== cdp) return;
      const msg: BrowserLiveServerMessage = {
        type: "frame",
        data: f.data,
        width: f.metadata.deviceWidth ?? VIEWPORT.width,
        height: f.metadata.deviceHeight ?? VIEWPORT.height,
        url: page.url(),
      };
      for (const v of p.viewers.values()) safeSend(v, msg);
      // A page's own script can move focus (autofocus, a dialog): checked at most every 300 ms while frames come.
      if (Date.now() - p.focusCheckedAt >= 300) void this.checkFocus(p);
    });
    await cdp
      .send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 })
      .catch(() => undefined);
  }

  /**
   * The live view's focus message (W-03): whether the focused element is editable and a password
   * field. Sent to every viewer when it changes; nothing about the field's content.
   */
  private async checkFocus(p: Profile): Promise<void> {
    const page = p.page;
    if (p.focusChecking || !page || page.isClosed() || p.viewers.size === 0) return;
    p.focusChecking = true;
    p.focusCheckedAt = Date.now();
    try {
      const now = await within(focusedField(page), 2000).catch(() => undefined);
      if (!now) return;
      if (p.focus && p.focus.editable === now.editable && p.focus.password === now.password) return;
      p.focus = now;
      for (const v of p.viewers.values()) safeSend(v, { type: "focus", ...now });
    } finally {
      p.focusChecking = false;
    }
  }

  /** For BrowserSession. */
  netCheck(url: string): Promise<string | null> {
    return this.checkUrl(url);
  }
}

async function liveInput(
  service: PlaywrightBrowserService,
  ownerId: string,
  page: Page,
  msg: BrowserLiveClientMessage,
  viewer: LiveViewer,
): Promise<void> {
  switch (msg.type) {
    case "mouse": {
      const button = msg.button ?? "left";
      if (msg.action === "move") await page.mouse.move(msg.x, msg.y);
      else if (msg.action === "down") {
        await page.mouse.move(msg.x, msg.y);
        await page.mouse.down({ button });
      } else if (msg.action === "up") {
        await page.mouse.move(msg.x, msg.y);
        await page.mouse.up({ button });
      } else if (msg.action === "click") await page.mouse.click(msg.x, msg.y, { button });
      else {
        await page.mouse.move(msg.x, msg.y);
        await page.mouse.wheel(msg.deltaX ?? 0, msg.deltaY ?? 0);
      }
      return;
    }
    case "key":
      if (msg.action === "press") await page.keyboard.press(msg.key);
      else if (msg.action === "down") await page.keyboard.down(msg.key);
      else await page.keyboard.up(msg.key);
      return;
    case "text":
      // Whatever the owner types (passwords, codes) is scrubbed from everything a bot reads later,
      // also if a page echoes it back. Held in memory only.
      if (msg.text.length >= 4) service.rememberSecret(ownerId, msg.text);
      await page.keyboard.type(msg.text);
      return;
    case "goto": {
      const problem = await service.netCheck(msg.url);
      if (problem) {
        safeSend(viewer, { type: "error", message: problem });
        return;
      }
      await page.goto(msg.url, { timeout: 20_000 }).catch(() => undefined);
      return;
    }
    case "back":
      await page.goBack({ timeout: 10_000 }).catch(() => undefined);
      return;
    default:
      return;
  }
}

/**
 * Whether the page's focused element is editable / a password field. Follows shadow roots and, when
 * an iframe has focus, the frame that holds it. Reads only the element's kind, never its value.
 */
async function focusedField(page: Page): Promise<{ editable: boolean; password: boolean }> {
  type Probe = { kind: "none" | "frame" } | { kind: "field"; editable: boolean; password: boolean };
  const top = (await page.mainFrame().evaluate(FOCUS_PROBE)) as Probe;
  if (top.kind === "field") return { editable: top.editable, password: top.password };
  if (top.kind === "frame") {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      const r = (await frame.evaluate(FOCUS_PROBE).catch(() => null)) as Probe | null;
      if (r?.kind === "field" && r.editable) return { editable: true, password: r.password };
    }
  }
  return { editable: false, password: false };
}

/** Runs in the page (as a string: the hub has no DOM types). Returns only the focused element's kind. */
const FOCUS_PROBE = `(() => {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  if (!el) return { kind: "none" };
  if (el.tagName === "IFRAME" || el.tagName === "FRAME") return { kind: "frame" };
  const NOT_TEXT = ["button", "checkbox", "radio", "submit", "reset", "image", "file", "range", "color", "hidden"];
  if (el.tagName === "INPUT") {
    const type = (el.getAttribute("type") || "text").toLowerCase();
    const editable = !NOT_TEXT.includes(type) && !el.disabled && !el.readOnly;
    return { kind: "field", editable, password: editable && type === "password" };
  }
  if (el.tagName === "TEXTAREA") return { kind: "field", editable: !el.disabled && !el.readOnly, password: false };
  return { kind: "field", editable: el.isContentEditable === true, password: false };
})()`;

function safeSend(v: LiveViewer, msg: BrowserLiveServerMessage): void {
  try {
    v.send(msg);
  } catch {
    // the socket is going away
  }
}

async function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const t = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([p, t]);
  } finally {
    clearTimeout(timer);
  }
}

/** The little of the DOM the page-side functions use (the hub compiles without DOM types). */
interface DomElement {
  tagName: string;
  isContentEditable?: boolean;
  getAttribute(name: string): string | null;
  style: { outline: string; outlineOffset: string };
}

/** What an element is, for the gateway's checks (password field, file input …). */
export interface ElementFacts extends RefInfo {
  ref: string;
  password: boolean;
  file: boolean;
  editable: boolean;
}

/**
 * The run's handle on the profile it holds. Every action first waits while the owner has taken
 * over (W-05). Texts going back are masked (field values) and scrubbed (vault passwords).
 */
export class BrowserSession {
  constructor(
    private readonly service: PlaywrightBrowserService,
    private readonly p: Profile,
    readonly runId: string,
  ) {}

  private async page(signal: AbortSignal): Promise<Page> {
    await this.service.untilFree(this.p, signal);
    const page = this.p.page;
    if (!page || page.isClosed())
      throw new ToolError("Webbläsaren har stängts. Öppna sidan igen med browser_open.", { code: "browser_page_changed" });
    return page;
  }

  get takenOver(): boolean {
    return !!this.p.takeoverBy;
  }

  url(): string {
    return this.p.page && !this.p.page.isClosed() ? this.p.page.url() : "about:blank";
  }

  private scrub(text: string): string {
    return scrubSecrets(text, this.p.secrets);
  }

  /** Chromium may make unrelated background requests during navigation. */
  private blockedSince(since: number, target: string): { host: string; reason: string } | null {
    const host = URL.parse(target)?.hostname.replace(/^\[|\]$/g, "");
    return [...this.p.blocked].reverse().find((b) => b.at >= since && b.host.replace(/^\[|\]$/g, "") === host) ?? null;
  }

  async open(url: string, signal: AbortSignal): Promise<{ url: string; title: string }> {
    const problem = await this.service.netCheck(url);
    if (problem) throw new ToolRefusal(problem, "browser_blocked_address");
    const page = await this.page(signal);
    const started = Date.now();
    let status: number | null = null;
    let destination = url;
    // HTTPS redirects may fail before the page receives a response.
    const failed = (request: Request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) destination = request.url();
    };
    page.on("requestfailed", failed);
    try {
      const res = await page.goto(url, { timeout: 20_000, waitUntil: "domcontentloaded" });
      status = res?.status() ?? null;
      if (res?.headers()["x-redaktionen-blocked"]) {
        const b = this.blockedSince(started, res.url());
        throw new ToolRefusal(`Sidan kunde inte öppnas: ${b?.reason ?? "adressen är spärrad."}`, "browser_blocked_address");
      }
    } catch (err) {
      if (err instanceof ToolRefusal) throw err;
      const b = this.blockedSince(started, destination);
      if (b) throw new ToolRefusal(`Sidan kunde inte öppnas: ${b.reason}`, "browser_blocked_address");
      throw new ToolError(`Sidan kunde inte öppnas: ${(err as Error).message.split("\n")[0]}`);
    } finally {
      page.off("requestfailed", failed);
    }
    this.p.refs.clear();
    if (status !== null && status >= 400) throw new ToolError(`Sidan svarade med HTTP ${status}.`, { external: false });
    return { url: page.url(), title: this.scrub(await page.title().catch(() => "")) };
  }

  /** Reads the page; a long page comes in parts of MAX_READ_CHARS (`part` counts from 1). Refs cover the whole page. */
  async read(signal: AbortSignal, part = 1): Promise<PageRead> {
    const page = await this.page(signal);
    await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => undefined);
    const raw = await page.ariaSnapshot({ mode: "ai", timeout: 10_000 }).catch((err: Error) => {
      throw new ToolError(`Sidan kunde inte läsas: ${err.message.split("\n")[0]}`);
    });
    this.p.refs = indexRefs(raw);
    const parts = readParts(this.scrub(maskFieldValues(raw)), MAX_READ_CHARS);
    const n = parts.length;
    if (part > n) throw new ToolError(`Sidan har bara ${n} ${n === 1 ? "del" : "delar"}. Läs del 1${n > 1 ? `–${n}` : ""}.`);
    const loginForm = await this.hasVisible(page, 'input[type="password" i]');
    return { url: page.url(), title: this.scrub(await page.title().catch(() => "")), text: parts[part - 1]!, part, parts: n, loginForm };
  }

  private async hasVisible(page: Page, selector: string): Promise<boolean> {
    for (const frame of page.frames()) {
      if (
        await frame
          .locator(selector)
          .filter({ visible: true })
          .count()
          .catch(() => 0)
      )
        return true;
    }
    return false;
  }

  /**
   * Looks a ref up on the page as it is now (a fresh snapshot): its role and name as the page
   * names them, and what kind of element it is. Throws if the ref is unknown.
   */
  async element(ref: string, signal: AbortSignal): Promise<ElementFacts> {
    if (!REF_PATTERN.test(ref))
      throw new ToolError(`"${ref.slice(0, 40)}" är ingen giltig ref. Läs sidan med browser_read och använd en ref därifrån.`, {
        code: "browser_page_changed",
      });
    const page = await this.page(signal);
    const snap = await page.ariaSnapshot({ mode: "ai", timeout: 10_000 }).catch(() => "");
    const refs = indexRefs(snap);
    this.p.refs = refs;
    const info = refs.get(ref);
    if (!info) throw new ToolError(`Ref ${ref} finns inte på sidan längre. Läs sidan igen med browser_read.`, { code: "browser_page_changed" });
    const facts = await this.locator(page, ref)
      .evaluate(
        (el: DomElement) => {
          const tag = el.tagName.toUpperCase();
          const type = tag === "INPUT" ? (el.getAttribute("type") ?? "text").toLowerCase() : "";
          const ac = (el.getAttribute("autocomplete") ?? "").toLowerCase();
          return {
            password: type === "password" || ac.includes("current-password") || ac.includes("new-password"),
            file: type === "file",
            editable: tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable === true,
          };
        },
        undefined,
        { timeout: 5000 },
      )
      .catch(() => null);
    if (!facts) throw new ToolError(`Ref ${ref} gick inte att hitta på sidan. Läs sidan igen med browser_read.`, { code: "browser_page_changed" });
    return { ref, role: info.role, name: this.scrub(info.name), ...facts };
  }

  private locator(page: Page, ref: string): Locator {
    return page.locator(`aria-ref=${ref}`);
  }

  async click(ref: string, signal: AbortSignal): Promise<{ url: string; title: string }> {
    const page = await this.page(signal);
    await this.locator(page, ref).click({ timeout: 8000 });
    await settle(page);
    this.p.refs.clear();
    return { url: page.url(), title: this.scrub(await page.title().catch(() => "")) };
  }

  async type(ref: string, text: string, submit: boolean, signal: AbortSignal): Promise<{ url: string; title: string }> {
    const page = await this.page(signal);
    const loc = this.locator(page, ref);
    await loc.fill(text, { timeout: 8000 });
    if (submit) {
      await loc.press("Enter", { timeout: 5000 });
      await settle(page);
    }
    return { url: page.url(), title: this.scrub(await page.title().catch(() => "")) };
  }

  async key(key: string, signal: AbortSignal): Promise<{ url: string; title: string }> {
    const page = await this.page(signal);
    await page.keyboard.press(key === "Space" ? " " : key);
    await settle(page);
    return { url: page.url(), title: this.scrub(await page.title().catch(() => "")) };
  }

  async back(signal: AbortSignal): Promise<{ url: string; title: string }> {
    const page = await this.page(signal);
    await page.goBack({ timeout: 15_000, waitUntil: "domcontentloaded" }).catch(() => undefined);
    this.p.refs.clear();
    return { url: page.url(), title: this.scrub(await page.title().catch(() => "")) };
  }

  /**
   * A JPEG of the page. For the model every text field is masked (passwords, codes, anything
   * typed); for an approval card (the owner's) only password fields, and the target is outlined.
   */
  async screenshot(kind: "model" | "card", signal: AbortSignal, highlightRef?: string, quality = 60): Promise<Buffer> {
    const page = await this.page(signal);
    const selector = kind === "model" ? MODEL_MASK_SELECTOR : CARD_MASK_SELECTOR;
    const mask = page.frames().map((f: Frame) => f.locator(selector));
    const target = highlightRef ? this.locator(page, highlightRef) : null;
    const restore = target
      ? await target
          .evaluate(
            (h: DomElement) => {
              const prev = [h.style.outline, h.style.outlineOffset];
              h.style.outline = "3px solid #e11d48";
              h.style.outlineOffset = "2px";
              return prev;
            },
            undefined,
            { timeout: 3000 },
          )
          .catch(() => null)
      : null;
    try {
      return await page.screenshot({ type: "jpeg", quality, mask, maskColor: "#334155", timeout: 15_000 });
    } finally {
      if (target && restore) {
        await target
          .evaluate(
            (el: DomElement, prev: string[]) => {
              el.style.outline = prev[0] ?? "";
              el.style.outlineOffset = prev[1] ?? "";
            },
            restore,
            { timeout: 3000 },
          )
          .catch(() => undefined);
      }
    }
  }

  /**
   * The vault fills a login (A-03): username and password go from the hub straight into the
   * fields, never through the model. The fields must be in a frame on the login's site, and the
   * page itself must be on it too. Returns which fields were filled.
   */
  async fillLogin(
    site: string,
    username: string,
    password: string,
    signal: AbortSignal,
  ): Promise<{ username: boolean; password: boolean; insecure: boolean }> {
    const page = await this.page(signal);
    const none = { username: false, password: false, insecure: false };
    if (!siteMatches(page.url(), site)) return none;
    // Only over an encrypted connection (page and frame), except the tests' own origins.
    if (!this.service.secureForSecrets(page.url())) return { ...none, insecure: true };
    let insecure = false;
    for (const frame of page.frames()) {
      if (!siteMatches(frame.url(), site)) continue;
      const pw = frame.locator('input[type="password" i]').filter({ visible: true }).first();
      const user = frame
        .locator('input[autocomplete~="username" i], input[type="email" i], input[type="text" i], input:not([type])')
        .filter({ visible: true })
        .first();
      const hasPw = (await pw.count()) > 0;
      const hasUser = (await user.count()) > 0;
      if (!hasPw && !hasUser) continue;
      if (!this.service.secureForSecrets(frame.url())) {
        insecure = true;
        continue;
      }
      // Remember first: from now on the exact password is scrubbed from every text.
      this.service.rememberSecret(this.p.ownerId, password);
      if (hasUser) await user.fill(username, { timeout: 5000 });
      if (hasPw) await pw.fill(password, { timeout: 5000 });
      return { username: hasUser, password: hasPw, insecure: false };
    }
    return { ...none, insecure };
  }

  domain(): string {
    return domainOf(this.url());
  }
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("domcontentloaded", { timeout: 5000 }).catch(() => undefined);
  await page.waitForTimeout(150);
}

/** Where the hub listens, for the network lock (its own port is never reachable). */
export function hubAddressOf(app: { server: { address(): unknown } }, config: { publicUrl: string; webOrigin: string }): () => HubAddress {
  return () => {
    const addr = app.server.address() as { port?: number } | string | null;
    const ports = addr && typeof addr === "object" && addr.port ? [addr.port] : [];
    const hostPorts: string[] = [];
    for (const raw of [config.publicUrl, config.webOrigin]) {
      try {
        const u = new URL(raw);
        hostPorts.push(`${u.hostname.toLowerCase()}:${u.port || (u.protocol === "https:" ? 443 : 80)}`);
      } catch {
        // not a URL
      }
    }
    return { ports, hostPorts };
  };
}
