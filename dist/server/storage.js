import { promises as fs } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
// ids come from the client: allow only a plain file name
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;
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
export class DiskStorage {
    opts;
    locks = new Map();
    timer;
    ttl;
    constructor(opts) {
        this.opts = opts;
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
    partsDir(id) {
        return path.join(this.opts.dir, "parts", id);
    }
    metaPath(id) {
        return path.join(this.opts.dir, "meta", `${id}.json`);
    }
    filePath(id) {
        return path.join(this.opts.dir, "files", id);
    }
    /** Path of a finished file (for serving it), or null if it does not exist. */
    async getPath(id) {
        const p = this.filePath(this.safeId(id));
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
    /** run fn after every earlier operation on the same id has finished */
    lock(id, fn) {
        const prev = this.locks.get(id) ?? Promise.resolve();
        const run = prev.then(fn, fn);
        const tail = run.catch(() => { });
        this.locks.set(id, tail);
        tail.then(() => {
            if (this.locks.get(id) === tail)
                this.locks.delete(id);
        });
        return run;
    }
    async readJson(p) {
        try {
            return JSON.parse(await fs.readFile(p, "utf8"));
        }
        catch {
            return null;
        }
    }
    async existingOwner(id) {
        const done = await this.readJson(this.metaPath(id));
        if (done)
            return done.owner;
        const partial = await this.readJson(path.join(this.partsDir(id), "meta.json"));
        return partial?.owner ?? null;
    }
    async writeAtomic(p, data) {
        const tmp = `${p}.${randomBytes(6).toString("hex")}.tmp`;
        await fs.writeFile(tmp, data);
        await fs.rename(tmp, p);
    }
    /* ---------------- authorization ---------------- */
    /** Plug into the Router's `authorize` (combine it with your own login check). */
    authorize = async (info) => {
        let id;
        try {
            id = this.safeId(info.id);
        }
        catch {
            return false;
        }
        const existing = await this.existingOwner(id);
        return existing === null || existing === this.owner(info.session);
    };
    /* ---------------- hooks ---------------- */
    hooks = {
        upload: (chunk, index, meta, session) => this.upload(chunk, index, meta, session),
        delete: (id, session) => this.delete(id, session),
    };
    /** Idempotent per (meta.id, index): a retried chunk just overwrites itself. */
    async upload(chunk, index, meta, session) {
        const id = this.safeId(meta.id);
        await this.lock(id, async () => {
            const owner = this.owner(session);
            const existing = await this.existingOwner(id);
            if (existing !== null && existing !== owner)
                throw new Error("Forbidden");
            const pdir = this.partsDir(id);
            await fs.mkdir(pdir, { recursive: true });
            const recordPath = path.join(pdir, "meta.json");
            if (!(await this.readJson(recordPath))) {
                const record = { owner, meta, createdAt: Date.now() };
                await this.writeAtomic(recordPath, JSON.stringify(record));
            }
            await this.writeAtomic(path.join(pdir, String(index)), chunk);
            const have = new Set((await fs.readdir(pdir)).filter((n) => /^\d+$/.test(n)).map(Number));
            for (let i = 0; i < meta.totalChunks; i++) {
                if (!have.has(i))
                    return; // not complete yet
            }
            await this.assemble(id, meta, owner);
        });
    }
    async assemble(id, meta, owner) {
        const pdir = this.partsDir(id);
        const final = this.filePath(id);
        await fs.mkdir(path.dirname(final), { recursive: true });
        await fs.mkdir(path.dirname(this.metaPath(id)), { recursive: true });
        const tmp = `${final}.${randomBytes(6).toString("hex")}.tmp`;
        const handle = await fs.open(tmp, "w");
        let size = 0;
        try {
            for (let i = 0; i < meta.totalChunks; i++) {
                const part = await fs.readFile(path.join(pdir, String(i)));
                size += part.byteLength;
                await handle.write(part);
            }
        }
        finally {
            await handle.close();
        }
        if (size !== meta.size) {
            await fs.rm(tmp, { force: true });
            await fs.rm(pdir, { recursive: true, force: true });
            throw new Error(`Assembled size ${size} != declared ${meta.size}`);
        }
        await fs.rename(tmp, final);
        const record = { owner, meta, createdAt: Date.now() };
        await this.writeAtomic(this.metaPath(id), JSON.stringify(record));
        await fs.rm(pdir, { recursive: true, force: true });
        await this.opts.onComplete?.({ id, path: final, meta, owner });
    }
    async delete(id, session) {
        const safe = this.safeId(id);
        await this.lock(safe, async () => {
            const existing = await this.existingOwner(safe);
            if (existing === null)
                return; // nothing to delete
            if (existing !== this.owner(session))
                throw new Error("Forbidden");
            await fs.rm(this.filePath(safe), { force: true });
            await fs.rm(this.metaPath(safe), { force: true });
            await fs.rm(this.partsDir(safe), { recursive: true, force: true });
        });
    }
    /* ---------------- cleanup ---------------- */
    /** Delete incomplete uploads that have not been touched for maxAgeMs. */
    async sweep(maxAgeMs = this.ttl) {
        const root = path.join(this.opts.dir, "parts");
        let names;
        try {
            names = await fs.readdir(root);
        }
        catch {
            return 0;
        }
        let removed = 0;
        const now = Date.now();
        for (const name of names) {
            const dir = path.join(root, name);
            try {
                const stat = await fs.stat(dir); // mtime changes on every chunk write
                if (now - stat.mtimeMs > maxAgeMs) {
                    await this.lock(name, () => fs.rm(dir, { recursive: true, force: true }));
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
