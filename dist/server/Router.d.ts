import { Router as HttpRouter } from "xanout";
import { FileMeta } from "../include/file";
import { MemorySessionStore, Session, SessionStore } from "../include/session";
import { DiskStorage } from "./storage";
export { MemorySessionStore };
export { DiskStorage } from "./storage";
export type { DiskStorageOptions } from "./storage";
export type { Session, SessionStore, FileMeta };
export type FileHooks = {
    /** store one chunk. Make it idempotent per (meta.id, index): clients retry. */
    upload: (chunk: Uint8Array, index: number, meta: FileMeta, session?: Session) => void | Promise<void>;
    delete: (id: string, session?: Session) => void | Promise<void>;
};
export type RouterConfig = {
    /**
     * Where files go.
     * - a string: a directory path. A DiskStorage is created for it automatically
     *   (chunks are assembled, sizes verified, owners enforced, stale parts swept).
     *   It is available as `router.storage`.
     * - an object: your own upload/delete hooks (S3, database, ...).
     */
    file: string | FileHooks;
    /**
     * Authorization for file actions. Return false to answer 403.
     * Without it ANY client that can reach the endpoint may upload and delete,
     * so set it and check session.userId and file ownership.
     * When `file` is a path and this is not set, the storage's own owner check is used.
     */
    authorize?: (info: {
        action: "upload" | "delete";
        id: string;
        session: Session;
        ctx: any;
    }) => boolean | Promise<boolean>;
    /** extra gate for session creation (captcha, ...). Return false to answer 403. */
    onHandshake?: (ctx: any) => boolean | Promise<boolean>;
    /**
     * Identify the caller for the handshake limiter, e.g. the real client IP from
     * your proxy: (ctx) => ctx.headers.get("cf-connecting-ip"). Only trust proxy
     * headers when your proxy sets them. Default: ctx.ip when the framework has it.
     */
    clientId?: (ctx: any) => string | null | undefined;
    /** new sessions allowed per client per window (default 30 / minute) */
    handshakeLimit?: {
        max: number;
        windowMs: number;
    };
    store?: SessionStore;
    /** sliding session lifetime in ms (default 10 minutes) */
    sessionTtl?: number;
    /** per-session request budget (default 1000 requests / minute) */
    rateLimit?: {
        max: number;
        windowMs: number;
    };
    /** set false only for plain-http local development */
    secureCookies?: boolean;
    limits?: {
        maxChunkSize?: number;
        maxFileSize?: number;
        maxTotalChunks?: number;
        maxBodyBytes?: number;
        maxDecompressedBytes?: number;
    };
};
declare class Router extends HttpRouter {
    #private;
    private config;
    private basePath;
    private hooks;
    private authorizeFn?;
    /** the DiskStorage created for a string `file` option (undefined with custom hooks) */
    readonly storage?: DiskStorage;
    private store;
    private ttl;
    private rate;
    private hsLimit;
    private hsBuckets;
    private secure;
    private limits;
    private _cookieName;
    constructor(basePath: string, config: RouterConfig);
    /** The session of the current request (inside a route handler). */
    getSession(): Session | undefined;
    /**
     * Attach a user to the current session (call after you verified the login).
     * Rotates the session id, which prevents session fixation.
     */
    setUser(userId: string | undefined): Promise<void>;
    /** Destroy the current session. */
    logout(): Promise<void>;
    /** Server-side upload of a File through the same hooks. */
    uploadFile(file: File): Promise<FileMeta>;
    deleteFile(id: string): Promise<void>;
    /** Stop background timers (the storage cleanup). Call on shutdown or in tests. */
    close(): void;
}
export default Router;
