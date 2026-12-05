import type { RealtimeEvent } from "@redaktionen/shared";

/** Minimal socket surface we need (satisfied by the `ws` WebSocket). */
export interface RealtimeSocket {
  readyState: number;
  send(data: string): void;
}

const OPEN = 1;

/**
 * Fan-out of realtime events to the sockets of logged-in users. Callers decide who may see
 * an event; this class only delivers.
 */
export class RealtimeHub {
  private sockets = new Map<string, Set<RealtimeSocket>>();

  add(userId: string, socket: RealtimeSocket): () => void {
    let set = this.sockets.get(userId);
    if (!set) {
      set = new Set();
      this.sockets.set(userId, set);
    }
    set.add(socket);
    return () => {
      set.delete(socket);
      if (set.size === 0) this.sockets.delete(userId);
    };
  }

  toUser(userId: string, event: RealtimeEvent): void {
    const set = this.sockets.get(userId);
    if (!set) return;
    const data = JSON.stringify(event);
    for (const s of set) if (s.readyState === OPEN) s.send(data);
  }

  toAllExcept(userId: string | null, event: RealtimeEvent): void {
    for (const id of this.sockets.keys()) if (id !== userId) this.toUser(id, event);
  }

  toAll(event: RealtimeEvent): void {
    this.toAllExcept(null, event);
  }
}
