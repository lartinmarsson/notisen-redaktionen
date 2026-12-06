import { z } from "zod";
import { IdSchema, TimestampSchema } from "./common.js";

// ---------------------------------------------------------------------------------------------
// Milestone 5 step A: the browser (W-01–W-08) and the vault (A-01–A-05).

/**
 * GET /browser — the logged-in person's browser profile (one per person, shared by their bots).
 * available=false: no Chromium on the hub (BROWSER_EXECUTABLE_PATH); `unavailableReason` says why.
 * state: idle (no bot holds it), busy (a bot's task holds it), closed (not started; starts on use).
 */
export const BrowserQueueEntrySchema = z.object({ botId: IdSchema, botName: z.string(), runId: IdSchema, since: TimestampSchema });
export type BrowserQueueEntry = z.infer<typeof BrowserQueueEntrySchema>;

/**
 * M8 step B (G-08): a person finished a login hand-over in this browser (BankID or another strong login).
 * Since M8 step C the mark is stored per owner and site (`domain`, the site key) and stays across idle closes
 * and restarts until the owner logs out of the site or resets the browser (see BrowserProfile). While it is
 * there, every click, typing, key press and vault fill by a bot on that site asks, even on an allowed site.
 * `bankId`: the request or the site was BankID.
 */
export const BrowserStrongLoginSchema = z.object({
  byUserId: IdSchema,
  byName: z.string(),
  domain: z.string(),
  bankId: z.boolean(),
  since: TimestampSchema,
  /** The card's line, e.g. "Inloggad med BankID av Martin – varje handling frågar." */
  note: z.string(),
});
export type BrowserStrongLogin = z.infer<typeof BrowserStrongLoginSchema>;

/**
 * M8 step C (G-08): GET /browser/profile — the owner's browser profile and its logged-in sites. A mark stays
 * (across idle closes and restarts) until the owner logs out of the site (POST /browser/profile/logout {domain}:
 * the site's cookies and storage are cleared) or resets the browser (POST /browser/profile/reset: the whole
 * profile is wiped). `domain` is the site key: the host without port, cut to its last two labels ("bank.se").
 */
export const BrowserProfileSchema = z.object({
  /** closed | idle | busy, as in BrowserProfileStatus. */
  state: z.enum(["closed", "idle", "busy"]),
  /** Sites logged in through a hand-over; every bot action there asks. Newest first. */
  strongLogins: z.array(BrowserStrongLoginSchema),
});
export type BrowserProfile = z.infer<typeof BrowserProfileSchema>;
export const BrowserProfileResponseSchema = z.object({ profile: BrowserProfileSchema });
export type BrowserProfileResponse = z.infer<typeof BrowserProfileResponseSchema>;
/** POST /browser/profile/logout: a site key or any address/host on the site ("https://www.bank.se/x" → "bank.se"). */
export const BrowserProfileLogoutRequestSchema = z.object({ domain: z.string().trim().min(1).max(500) });
export type BrowserProfileLogoutRequest = z.infer<typeof BrowserProfileLogoutRequestSchema>;

export const BrowserProfileStatusSchema = z.object({
  available: z.boolean(),
  unavailableReason: z.string().nullable(),
  state: z.enum(["closed", "idle", "busy"]),
  /** The task holding the profile (one at a time per person). */
  holder: BrowserQueueEntrySchema.nullable(),
  /** Tasks waiting for the profile, first in line first. */
  queue: z.array(BrowserQueueEntrySchema),
  /** The page's address right now (null when closed). */
  url: z.string().nullable(),
  /** The owner controls the browser in the live view: the bots' browser tools wait. */
  takeover: z.boolean(),
  /** Live views open right now. */
  viewers: z.number().int(),
  /** M8 step B (G-08): the mark for the open page's site (GET /browser only; not in `browser.updated`). */
  strongLogin: BrowserStrongLoginSchema.nullable().optional(),
});
export type BrowserProfileStatus = z.infer<typeof BrowserProfileStatusSchema>;
export const BrowserStatusResponseSchema = z.object({ browser: BrowserProfileStatusSchema });
export type BrowserStatusResponse = z.infer<typeof BrowserStatusResponseSchema>;

/**
 * Approval card details for browser actions (approval.browser; null for every other tool).
 * action: click | type | key (asked every time by default; "allow always" stores a site rule
 * for bot + domain, not a tool rule) or fill_login (the vault, when the login asks per use;
 * "allow always" then counts as once). `screenshotId`: GET /browser/screenshots/:id (image/jpeg,
 * owner only) — the page as it was when asked, the target outlined, password fields masked.
 */
export const BrowserApprovalSchema = z.object({
  action: z.enum(["click", "type", "key", "fill_login"]),
  url: z.string(),
  domain: z.string(),
  /** click / type: the element as the page names it. */
  target: z.object({ role: z.string(), name: z.string() }).nullable(),
  /** type: the exact text the bot wants to type. */
  text: z.string().nullable(),
  /** key: the key, e.g. "Enter". */
  key: z.string().nullable(),
  /** fill_login: the vault login's title and username (never the password). */
  login: z.object({ id: z.string(), title: z.string(), username: z.string() }).nullable(),
  screenshotId: IdSchema.nullable(),
  /**
   * M8 step B (G-08): the browser session is logged in through a hand-over (BankID or another strong login),
   * so this action asks even on an allowed site. `note` is the card's line, e.g.
   * "Inloggad med BankID av Martin – varje handling frågar." Absent or null otherwise.
   */
  strongLogin: BrowserStrongLoginSchema.nullable().optional(),
});
export type BrowserApproval = z.infer<typeof BrowserApprovalSchema>;

/** Per bot + domain: the bot may click, type and press keys there without asking (W-07). */
export const BrowserSiteRuleSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  domain: z.string(),
  createdAt: TimestampSchema,
});
export type BrowserSiteRule = z.infer<typeof BrowserSiteRuleSchema>;
/** GET /bots/:id/browser/site-rules (owner); DELETE /bots/:id/browser/site-rules/:ruleId → 204. */
export const BrowserSiteRulesResponseSchema = z.object({ rules: z.array(BrowserSiteRuleSchema) });
export type BrowserSiteRulesResponse = z.infer<typeof BrowserSiteRulesResponseSchema>;

/** Admin: domains no bot's browser may reach (the domain and its subdomains, every request). */
export const BlockedDomainSchema = z.object({
  id: IdSchema,
  domain: z.string(),
  createdBy: IdSchema.nullable(),
  createdAt: TimestampSchema,
});
export type BlockedDomain = z.infer<typeof BlockedDomainSchema>;
/** GET /admin/browser/blocked-domains; DELETE /admin/browser/blocked-domains/:id → 204. */
export const BlockedDomainsResponseSchema = z.object({ domains: z.array(BlockedDomainSchema) });
export type BlockedDomainsResponse = z.infer<typeof BlockedDomainsResponseSchema>;
/** POST /admin/browser/blocked-domains — "bank.se" (no scheme, path or port). 201 { domain }. */
export const CreateBlockedDomainRequestSchema = z.object({
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(253)
    .regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)*\.?$/, "Ange en domän, t.ex. bank.se (utan https:// och sökväg)"),
});
export type CreateBlockedDomainRequest = z.infer<typeof CreateBlockedDomainRequestSchema>;
export const BlockedDomainResponseSchema = z.object({ domain: BlockedDomainSchema });
export type BlockedDomainResponse = z.infer<typeof BlockedDomainResponseSchema>;

/**
 * "Logga in åt mig" (W-04–W-06): a bot asked its owner to log in (or do 2FA / BankID) in the
 * live view. The run is parked until the owner presses Klar (POST /browser/logins/:id/done),
 * cancels (…/cancel) or the request expires (APPROVAL_TTL_HOURS); then the bot continues.
 */
export const BrowserLoginStatusSchema = z.enum(["pending", "done", "cancelled", "expired"]);
export type BrowserLoginStatus = z.infer<typeof BrowserLoginStatusSchema>;
export const BrowserLoginRequestSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  runId: IdSchema,
  threadId: IdSchema,
  /** The page the bot was on (the live view opens it if the browser has restarted). */
  url: z.string(),
  domain: z.string(),
  /** The bot's own words, e.g. "Sidan vill ha BankID". Written by the bot: show as its text. */
  reason: z.string(),
  status: BrowserLoginStatusSchema,
  expiresAt: TimestampSchema,
  resolvedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
});
export type BrowserLoginRequest = z.infer<typeof BrowserLoginRequestSchema>;
/** GET /browser/logins?status=&botId= — own, newest first. */
export const BrowserLoginsQuerySchema = z.object({
  status: BrowserLoginStatusSchema.optional(),
  botId: IdSchema.optional(),
});
export const BrowserLoginsResponseSchema = z.object({ logins: z.array(BrowserLoginRequestSchema) });
export type BrowserLoginsResponse = z.infer<typeof BrowserLoginsResponseSchema>;
/** GET /browser/logins/:id, POST /browser/logins/:id/done | /cancel (409 if no longer pending). */
export const BrowserLoginResponseSchema = z.object({ login: BrowserLoginRequestSchema });
export type BrowserLoginResponse = z.infer<typeof BrowserLoginResponseSchema>;

// ------------------------------------------------------------------ live view (W-03) — WebSocket GET /browser/live

/** Client → hub. Input (mouse/key/text/goto/back) is only acted on while this socket has taken over. */
export const BrowserLiveClientMessageSchema = z.discriminatedUnion("type", [
  /** Take over (the bots' browser tools wait) or hand back. Closing the socket hands back. */
  z.object({ type: z.literal("takeover"), on: z.boolean() }),
  /** x/y in CSS pixels of the frame (frame.width × frame.height). */
  z.object({
    type: z.literal("mouse"),
    action: z.enum(["move", "down", "up", "click", "wheel"]),
    x: z.number().min(0).max(10000),
    y: z.number().min(0).max(10000),
    button: z.enum(["left", "right", "middle"]).optional(),
    deltaX: z.number().min(-10000).max(10000).optional(),
    deltaY: z.number().min(-10000).max(10000).optional(),
  }),
  /** A key by name ("Enter", "Tab", "Backspace", "a", "Control+a" …). */
  z.object({ type: z.literal("key"), action: z.enum(["press", "down", "up"]), key: z.string().min(1).max(40) }),
  /** Text typed as is (passwords, codes). Never stored, logged or shown to a model. */
  z.object({ type: z.literal("text"), text: z.string().min(1).max(2000) }),
  /** Open an http/https address (same network rules as the bots). */
  z.object({ type: z.literal("goto"), url: z.string().min(1).max(2000) }),
  z.object({ type: z.literal("back") }),
]);
export type BrowserLiveClientMessage = z.infer<typeof BrowserLiveClientMessageSchema>;

/** Hub → client. */
export const BrowserLiveServerMessageSchema = z.discriminatedUnion("type", [
  /** First message, and again whenever the profile's status changes. `controlling`: this socket has taken over. */
  z.object({ type: z.literal("status"), browser: BrowserProfileStatusSchema, controlling: z.boolean() }),
  /** One JPEG frame, base64. width/height: the page's CSS size the frame shows. */
  z.object({ type: z.literal("frame"), data: z.string(), width: z.number(), height: z.number(), url: z.string() }),
  /** Something the hub could not do (Swedish), e.g. an address the network rules refuse. */
  z.object({ type: z.literal("error"), message: z.string() }),
  /**
   * What has focus on the page, so a phone knows when to open its keyboard: sent once the page is
   * open and again whenever it changes. `editable`: a text field, text area or editable element has
   * focus (also in a frame). `password`: that field is a password field. Never anything about its
   * content, name or position.
   */
  z.object({ type: z.literal("focus"), editable: z.boolean(), password: z.boolean() }),
]);
export type BrowserLiveServerMessage = z.infer<typeof BrowserLiveServerMessageSchema>;

// ------------------------------------------------------------------ the vault (A-01–A-05)

/**
 * The vault's provider. Only the local development vault exists so far ("dev", development=true):
 * logins encrypted with the hub's SECRETS_KEY in the hub's database. 1Password / Bitwarden come later.
 */
export const VaultProviderInfoSchema = z.object({ id: z.string(), label: z.string(), development: z.boolean() });
export type VaultProviderInfo = z.infer<typeof VaultProviderInfoSchema>;

/** Which bots may use a login, and whether each use needs the owner's yes (A-02). */
export const VaultAccessSchema = z.object({ botId: IdSchema, requireApproval: z.boolean() });
export type VaultAccess = z.infer<typeof VaultAccessSchema>;

/** A login as listed: never the password (A-03). Only username and password are stored (A-05). */
export const VaultLoginSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** The site the login belongs to, e.g. "intranet.exempel.se"; also matches its subdomains. */
  site: z.string(),
  username: z.string(),
  access: z.array(VaultAccessSchema),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type VaultLogin = z.infer<typeof VaultLoginSchema>;
/** GET /vault — own logins. */
export const VaultResponseSchema = z.object({ provider: VaultProviderInfoSchema, logins: z.array(VaultLoginSchema) });
export type VaultResponse = z.infer<typeof VaultResponseSchema>;
export const VaultLoginResponseSchema = z.object({ login: VaultLoginSchema });
export type VaultLoginResponse = z.infer<typeof VaultLoginResponseSchema>;

const SiteSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(253)
  .regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)*(:\d{1,5})?$/, "Ange sajtens domän, t.ex. intranet.exempel.se");

/** POST /vault/logins — 201. No card numbers or BankID: username and password only (A-05). */
export const CreateVaultLoginRequestSchema = z.object({
  title: z.string().trim().min(1).max(120),
  site: SiteSchema,
  username: z.string().min(1).max(300),
  password: z.string().min(1).max(500),
  access: z.array(VaultAccessSchema).max(100).optional(),
});
export type CreateVaultLoginRequest = z.infer<typeof CreateVaultLoginRequestSchema>;
/** PATCH /vault/logins/:id — any part; DELETE /vault/logins/:id → 204. */
export const UpdateVaultLoginRequestSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  site: SiteSchema.optional(),
  username: z.string().min(1).max(300).optional(),
  password: z.string().min(1).max(500).optional(),
});
export type UpdateVaultLoginRequest = z.infer<typeof UpdateVaultLoginRequestSchema>;
/** PUT /vault/logins/:id/access — replaces the list; only your own bots. */
export const SetVaultAccessRequestSchema = z.object({ access: z.array(VaultAccessSchema).max(100) });
export type SetVaultAccessRequest = z.infer<typeof SetVaultAccessRequestSchema>;

/**
 * A-04: every use of a login, newest first (GET /vault/usage?loginId=). outcome: filled, denied
 * (the owner said no on the card), refused (not allowed for the bot, wrong site, no fields).
 */
export const VaultUsageSchema = z.object({
  id: IdSchema,
  loginId: z.string(),
  loginTitle: z.string(),
  botId: IdSchema.nullable(),
  runId: IdSchema.nullable(),
  domain: z.string(),
  outcome: z.enum(["filled", "denied", "refused"]),
  createdAt: TimestampSchema,
});
export type VaultUsage = z.infer<typeof VaultUsageSchema>;
export const VaultUsageQuerySchema = z.object({ loginId: z.string().max(200).optional() });
export const VaultUsageResponseSchema = z.object({ usage: z.array(VaultUsageSchema) });
export type VaultUsageResponse = z.infer<typeof VaultUsageResponseSchema>;
