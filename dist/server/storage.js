import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
// ids come from the client: allow only a plain file name
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
const TEMP_PREFIX = ".up_";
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
export class DiskStorage {
    opts;
    /** uploads in progress, by final path */
    uploads = new Map();
    locks = new Map();
    timer;
    ttl;
    dirReady;
    /** pass to the Router: new Router("/api", { file: storage.hooks }) */
    hooks;
    constructor(opts) {
        this.opts = opts;
        this.hooks = {
            upload: (chunk, index, meta, session) => this.upload(chunk, index, meta, session),
            delete: (id, session) => this.delete(id, session),
            validate: (info) => this.validate(info),
            limits: opts.limits,
        };
        this.ttl = opts.partTtlMs ?? 60 * 60 * 1000;
        const every = opts.cleanupIntervalMs ?? 10 * 60 * 1000;
        if (every > 0) {
            this.timer = setInterval(() => void this.sweep().catch(() => { }), every);
            this.timer.unref?.();
        }
    }
    /* ---------------- paths ---------------- */
    safeId(id) {
        if (typeof id !== "string" || !SAFE_ID.test(id) || id.includes("..")) {
            throw new Error("Invalid file id");
        }
        return id;
    }
    tag(owner) {
        return createHash("sha256").update(owner).digest("hex").slice(0, 16);
    }
    finalPath(id, owner) {
        return path.join(this.opts.dir, `${this.tag(owner)}_${id}`);
    }
    tempPath(id, owner) {
        return path.join(this.opts.dir, `${TEMP_PREFIX}${this.tag(owner)}_${id}`);
    }
    ensureDir() {
        return (this.dirReady ??= fs.mkdir(this.opts.dir, { recursive: true }));
    }
    /**
     * Path of a finished file (for serving it), or null if it does not exist.
     * `owner` is the userId of whoever uploaded it ("anonymous" without a login).
     */
    async getPath(id, owner = "anonymous") {
        const p = this.finalPath(this.safeId(id), owner);
        try {
            await fs.access(p);
            return p;
        }
        catch {
            return null;
        }
    }
    /* ---------------- helpers ---------------- */
    owner(session) {
        return this.opts.ownerOf
            ? this.opts.ownerOf(session)
            : (session?.userId ?? "anonymous");
    }
    /** run fn after every earlier operation on the same key has finished */
    lock(key, fn) {
        const prev = this.locks.get(key) ?? Promise.resolve();
        const run = prev.then(fn, fn);
        const tail = run.catch(() => { });
        this.locks.set(key, tail);
        tail.then(() => {
            if (this.locks.get(key) === tail)
                this.locks.delete(key);
        });
        return run;
    }
    checkChunk(meta, index, length) {
        if (!Number.isInteger(meta.size) ||
            meta.size <= 0 ||
            !Number.isInteger(meta.chunkSize) ||
            meta.chunkSize <= 0 ||
            meta.totalChunks !== Math.max(1, Math.ceil(meta.size / meta.chunkSize))) {
            throw new Error("Invalid meta");
        }
        if (!Number.isInteger(index) || index < 0 || index >= meta.totalChunks) {
            throw new Error("Invalid chunk index");
        }
        const expected = index < meta.totalChunks - 1
            ? meta.chunkSize
            : meta.size - meta.chunkSize * (meta.totalChunks - 1);
        if (length !== expected) {
            throw new Error(`Chunk length ${length} != expected ${expected}`);
        }
    }
    /* ---------------- authorization ---------------- */
    /**
     * Default `validate` of `hooks` (wrap it to add your own login check).
     * Files are isolated per owner by name, so this only validates the id.
     */
    validate = async (info) => {
        try {
            this.safeId(info.id);
            return true;
        }
        catch {
            return false;
        }
    };
    /* ---------------- hooks ---------------- */
    /** Idempotent per (meta.id, index): a retried chunk just overwrites itself. */
    async upload(chunk, index, meta, session) {
        const id = this.safeId(meta.id);
        const owner = this.owner(session);
        const final = this.finalPath(id, owner);
        await this.lock(final, async () => {
            this.checkChunk(meta, index, chunk.byteLength);
            await this.ensureDir();
            const temp = this.tempPath(id, owner);
            let up = this.uploads.get(final);
            if (!up) {
                // a new upload must start at chunk 0; otherwise earlier chunks are gone
                // (process restart, cleanup) and the file could never be completed
                if (index !== 0)
                    throw new Error("Upload state lost, restart the upload");
                const handle = await fs.open(temp, "w");
                try {
                    await handle.truncate(meta.size); // pre-size (sparse), chunks land at their offsets
                }
                finally {
                    await handle.close();
                }
                up = { owner, meta, received: new Set(), updated: Date.now() };
                this.uploads.set(final, up);
            }
            else if (up.meta.size !== meta.size ||
                up.meta.chunkSize !== meta.chunkSize ||
                up.meta.totalChunks !== meta.totalChunks) {
                throw new Error("Upload meta changed");
            }
            try {
                const handle = await fs.open(temp, "r+");
                try {
                    await handle.write(chunk, 0, chunk.byteLength, index * meta.chunkSize);
                }
                finally {
                    await handle.close();
                }
            }
            catch (error) {
                this.uploads.delete(final); // temp file vanished or disk error: the upload must restart
                throw error;
            }
            up.received.add(index);
            up.updated = Date.now();
            if (up.received.size < meta.totalChunks)
                return;
            // every chunk arrived with its exact length, so the file is complete
            await fs.rename(temp, final); // replaces an older file of the same owner atomically
            this.uploads.delete(final);
            await this.opts.onComplete?.({ id, path: final, meta, owner });
        });
    }
    /** Deletes the owner's finished file and any unfinished upload of it. */
    async delete(id, session) {
        const safe = this.safeId(id);
        const owner = this.owner(session);
        const final = this.finalPath(safe, owner);
        await this.lock(final, async () => {
            this.uploads.delete(final);
            await fs.rm(final, { force: true });
            await fs.rm(this.tempPath(safe, owner), { force: true });
        });
    }
    /* ---------------- cleanup ---------------- */
    /** Delete unfinished uploads that have not been touched for maxAgeMs. */
    async sweep(maxAgeMs = this.ttl) {
        let names;
        try {
            names = await fs.readdir(this.opts.dir);
        }
        catch {
            return 0;
        }
        let removed = 0;
        const now = Date.now();
        for (const name of names) {
            if (!name.startsWith(TEMP_PREFIX))
                continue;
            const temp = path.join(this.opts.dir, name);
            const final = path.join(this.opts.dir, name.slice(TEMP_PREFIX.length));
            try {
                const stat = await fs.stat(temp); // mtime changes on every chunk write
                if (now - stat.mtimeMs > maxAgeMs) {
                    await this.lock(final, async () => {
                        this.uploads.delete(final);
                        await fs.rm(temp, { force: true });
                    });
                    removed++;
                }
            }
            catch {
                /* removed meanwhile */
            }
        }
        return removed;
    }
    close() {
        if (this.timer)
            clearInterval(this.timer);
    }
}
