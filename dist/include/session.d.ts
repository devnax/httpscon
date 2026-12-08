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
export declare class MemorySessionStore implements SessionStore {
    private maxSessions;
    private map;
    private timer;
    constructor(maxSessions?: number);
    get(id: string): Session | undefined;
    set(session: Session): void;
    delete(id: string): void;
    close(): void;
    private sweep;
}
