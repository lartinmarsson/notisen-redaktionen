import type { ConnectionStatus, Connector } from "@redaktionen/shared";

/**
 * An app as people see it under Appar: every connector on the same server address
 * (`Connector.appId`). Each connector is one account slot, so several accounts at one
 * service are several slots of one app.
 */
export interface App {
  /** The id of the app's first (oldest) slot; also the address of its page, /kopplingar/<id>. */
  id: string;
  /** The slot whose icon, name and description stand for the app. */
  first: Connector;
  /** Every slot, the first one first, then in the list's order. */
  slots: Connector[];
}

export function groupApps(connectors: Connector[]): App[] {
  const byApp = new Map<string, Connector[]>();
  for (const c of connectors) byApp.set(c.appId, [...(byApp.get(c.appId) ?? []), c]);
  return [...byApp.entries()].map(([id, list]) => {
    const first = list.find((c) => c.id === id) ?? list[0]!;
    return { id, first, slots: [first, ...list.filter((c) => c !== first)] };
  });
}

/** No sign-in, or a key the admin entered once: connected for everyone, nothing to click. */
export function isShared(c: Connector): boolean {
  return c.authMode === "none" || c.authMode === "shared_secret";
}

/**
 * One status for the whole app: turned off only when every slot is; otherwise a slot that
 * needs a new sign-in wins over a connected one, so it is never hidden behind "Kopplad".
 */
export function appStatus(app: App): ConnectionStatus {
  const on = app.slots.filter((s) => s.status !== "disabled");
  if (on.length === 0) return "disabled";
  if (on.some((s) => s.status === "needs_auth")) return "needs_auth";
  if (on.some((s) => s.status === "connected")) return "connected";
  return "not_connected";
}

/** The slot a new account goes into: the first one that is on and that you have no account in. */
export function freeSlot(app: App, mode?: Connector["authMode"]): Connector | undefined {
  return app.slots.find((s) => s.status === "not_connected" && !isShared(s) && (!mode || s.authMode === mode));
}

/** Slots at the same address can use different credentials and expose different tools. */
export function appAccount(app: App): Connector {
  return app.slots.find((s) => s.status === "connected") ?? freeSlot(app) ?? app.first;
}

export function canChooseSignIn(app: App): boolean {
  return !!freeSlot(app, "user_secret") && !!freeSlot(app, "oauth");
}

export function matchesSearch(app: App, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  return app.slots.some((s) => `${s.name} ${s.description ?? ""} ${s.accountLabel ?? ""}`.toLowerCase().includes(q));
}
