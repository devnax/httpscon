/**
 * In-process store. Fine for a single instance. For several instances or
 * restarts that must keep sessions, implement SessionStore on Redis/DB.
 */
export class MemorySessionStore {
    maxSessions;
    map = new Map();
    timer;
    constructor(maxSessions = 100_000) {
        this.maxSessions = maxSessions;
        this.timer = setInterval(() => this.sweep(), 60_000);
        this.timer.unref?.();
    }
    get(id) {
        const s = this.map.get(id);
        if (!s)
            return undefined;
        if (s.expires <= Date.now()) {
            this.map.delete(id);
            return undefined;
        }
        return s;
    }
    set(session) {
        if (!this.map.has(session.id) && this.map.size >= this.maxSessions) {
            // evict the oldest session instead of growing without bound
            const oldest = this.map.keys().next().value;
            if (oldest !== undefined)
                this.map.delete(oldest);
        }
        this.map.set(session.id, session);
    }
    delete(id) {
        this.map.delete(id);
    }
    close() {
        clearInterval(this.timer);
    }
    sweep() {
        const now = Date.now();
        for (const [id, s] of this.map) {
            if (s.expires <= now)
                this.map.delete(id);
        }
    }
}
