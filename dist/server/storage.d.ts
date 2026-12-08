import type { FileMeta } from "../include/file";
import type { Session } from "../include/session";
export type DiskStorageOptions = {
    /** root directory; created on first use */
    dir: string;
    /** owner of an upload. Default: session.userId, or "anonymous" for sessions without a user. */
    ownerOf?: (session?: Session) => string;
    /** called once a file is fully assembled and verified */
    onComplete?: (info: {
        id: string;
        path: string;
        meta: FileMeta;
        owner: string;
    }) => void | Promise<void>;
    /** incomplete uploads untouched for this long are deleted (default 1 hour) */
    partTtlMs?: number;
    /** how often the cleanup runs (default 10 minutes, 0 disables) */
    cleanupIntervalMs?: number;
};
/**
 * Stores chunks on disk, assembles the file when the last chunk arrives,
 * verifies the final size, and enforces per-owner access.
 *
 *   const storage = new DiskStorage({ dir: "./uploads" });
 *   new Router("/api", {
 *     file: storage.hooks,
 *     authorize: (info) => !!info.session.userId && storage.authorize(info),
 *   });
 */
export declare class DiskStorage {
    private opts;
    private locks;
    private timer?;
    private ttl;
    constructor(opts: DiskStorageOptions);
    private safeId;
    private partsDir;
    private metaPath;
    private filePath;
    /** Path of a finished file (for serving it), or null if it does not exist. */
    getPath(id: string): Promise<string | null>;
    private owner;
    /** run fn after every earlier operation on the same id has finished */
    private lock;
    private readJson;
    private existingOwner;
    private writeAtomic;
    /** Plug into the Router's `authorize` (combine it with your own login check). */
    authorize: (info: {
        action: "upload" | "delete";
        id: string;
        session: Session;
    }) => Promise<boolean>;
    readonly hooks: {
        upload: (chunk: Uint8Array, index: number, meta: FileMeta, session?: Session) => Promise<void>;
        delete: (id: string, session?: Session) => Promise<void>;
    };
    /** Idempotent per (meta.id, index): a retried chunk just overwrites itself. */
    upload(chunk: Uint8Array, index: number, meta: FileMeta, session?: Session): Promise<void>;
    private assemble;
    delete(id: string, session?: Session): Promise<void>;
    /** Delete incomplete uploads that have not been touched for maxAgeMs. */
    sweep(maxAgeMs?: number): Promise<number>;
    close(): void;
}
