export type Session = {
  /** random, unguessable; sent to the browser as an HttpOnly cookie */
  id: string;
  /** random per-session secret; only ever sent to the client in the handshake response */
  key: string;
  createdAt: number;
  expires: number;
  /** set it through router.setUser(); rotates the session id */
  userId?: string;
  /** free-form per-session data for your app */
  data: Record<string, unknown>;
  /** rate-limit state */
  hits: number;
  windowStart: number;
  /** recently used request nonces (replay protection): nonce -> time first seen */
  nonces: Record<string, number>;
};

export interface SessionStore {
  get(id: string): Session | undefined | Promise<Session | undefined>;
  set(session: Session): void | Promise<void>;
  delete(id: string): void | Promise<void>;
}

/**
 * In-process store. Fine for a single instance. For several instances or
 * restarts that must keep sessions, implement SessionStore on Redis/DB.
 */
export class MemorySessionStore implements SessionStore {
  private map = new Map<string, Session>();
  private timer: ReturnType<typeof setInterval>;

  constructor(private maxSessions = 100_000) {
    this.timer = setInterval(() => this.sweep(), 60_000);
    (this.timer as any).unref?.();
  }

  get(id: string) {
    const s = this.map.get(id);
    if (!s) return undefined;
    if (s.expires <= Date.now()) {
      this.map.delete(id);
      return undefined;
    }
    return s;
  }

  set(session: Session) {
    if (!this.map.has(session.id) && this.map.size >= this.maxSessions) {
      // evict the oldest session instead of growing without bound
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(session.id, session);
  }

  delete(id: string) {
    this.map.delete(id);
  }

  close() {
    clearInterval(this.timer);
  }

  private sweep() {
    const now = Date.now();
    for (const [id, s] of this.map) {
      if (s.expires <= now) this.map.delete(id);
    }
  }
}
