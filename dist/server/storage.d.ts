import type { FileMeta } from "../include/file";
import type { Session } from "../include/session";
export type DiskStorageOptions = {
    /** directory for the files; created on first use */
    dir: string;
    /** owner of an upload. Default: session.userId, or "anonymous" for sessions without a user. */
    ownerOf?: (session?: Session) => string;
    /** called once a file is fully received. Keep name/type/owner in your own database here. */
    onComplete?: (info: {
        id: string;
        path: string;
        meta: FileMeta;
        owner: string;
    }) => void | Promise<void>;
    /** size limits enforced by the Router (see FileLimits) */
    limits?: {
        maxChunkSize?: number;
        maxFileSize?: number;
        maxTotalChunks?: number;
        maxBodyBytes?: number;
        maxDecompressedBytes?: number;
    };
    /** unfinished uploads untouched for this long are deleted (default 1 hour) */
    partTtlMs?: number;
    /** how often the cleanup runs (default 10 minutes, 0 disables) */
    cleanupIntervalMs?: number;
};
export type Upload = {
    owner: string;
    meta: FileMeta;
    received: Set<number>;
    updated: number;
};
/**
 * Stores uploads in ONE flat directory, no sub-folders:
 *
 *   <dir>/<ownerHash>_<id>        finished file
 *   <dir>/.up_<ownerHash>_<id>    upload in progress (pre-sized, chunks written at their offsets)
 *
 * Every owner has their own namespace, so one user can never read, overwrite or
 * delete another user's file, even with the same id. The server remembers which
 * chunks arrived in memory: if the process restarts mid-upload the client gets an
 * error and has to restart that upload (leftover temp files are swept after partTtlMs).
 *
 *   const storage = new DiskStorage({ dir: "./uploads" });
 *   new Router("/api", { file: storage.hooks });
 */
export declare class DiskStorage {
    private opts;
    /** uploads in progress, by final path */
    private uploads;
    private locks;
    private timer?;
    private ttl;
    private dirReady?;
    /** pass to the Router: new Router("/api", { file: storage.hooks }) */
    readonly hooks: {
        upload: (chunk: Uint8Array, index: number, meta: FileMeta, session?: Session) => Promise<void>;
        delete: (id: string, session?: Session) => Promise<void>;
        validate: (info: {
            action: "upload" | "delete";
            id: string;
            session: Session;
            ctx?: any;
        }) => Promise<boolean>;
        limits: DiskStorageOptions["limits"];
    };
    constructor(opts: DiskStorageOptions);
    private safeId;
    private tag;
    private finalPath;
    private tempPath;
    private ensureDir;
    /**
     * Path of a finished file (for serving it), or null if it does not exist.
     * `owner` is the userId of whoever uploaded it ("anonymous" without a login).
     */
    getPath(id: string, owner?: string): Promise<string | null>;
    private owner;
    /** run fn after every earlier operation on the same key has finished */
    private lock;
    private checkChunk;
    /**
     * Default `validate` of `hooks` (wrap it to add your own login check).
     * Files are isolated per owner by name, so this only validates the id.
     */
    validate: (info: {
        action: "upload" | "delete";
        id: string;
        session: Session;
    }) => Promise<boolean>;
    /** Idempotent per (meta.id, index): a retried chunk just overwrites itself. */
    upload(chunk: Uint8Array, index: number, meta: FileMeta, session?: Session): Promise<void>;
    /** Deletes the owner's finished file and any unfinished upload of it. */
    delete(id: string, session?: Session): Promise<void>;
    /** Delete unfinished uploads that have not been touched for maxAgeMs. */
    sweep(maxAgeMs?: number): Promise<number>;
    close(): void;
}
