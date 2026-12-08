import { promises as fs } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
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

type Record_ = { owner: string; meta: FileMeta; createdAt: number };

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
  private locks = new Map<string, Promise<unknown>>();
  private timer?: ReturnType<typeof setInterval>;
  private ttl: number;

  constructor(private opts: DiskStorageOptions) {
    this.ttl = opts.partTtlMs ?? 60 * 60 * 1000;
    const every = opts.cleanupIntervalMs ?? 10 * 60 * 1000;
    if (every > 0) {
      this.timer = setInterval(() => void this.sweep().catch(() => {}), every);
      (this.timer as any).unref?.();
    }
  }

  /* ---------------- paths ---------------- */

  private safeId(id: string): string {
    if (typeof id !== "string" || !SAFE_ID.test(id) || id.includes("..")) {
      throw new Error("Invalid file id");
    }
    return id;
  }
  private partsDir(id: string) {
    return path.join(this.opts.dir, "parts", id);
  }
  private metaPath(id: string) {
    return path.join(this.opts.dir, "meta", `${id}.json`);
  }
  private filePath(id: string) {
    return path.join(this.opts.dir, "files", id);
  }

  /** Path of a finished file (for serving it), or null if it does not exist. */
  async getPath(id: string): Promise<string | null> {
    const p = this.filePath(this.safeId(id));
    try {
      await fs.access(p);
      return p;
    } catch {
      return null;
    }
  }

  /* ---------------- helpers ---------------- */

  private owner(session?: Session): string {
    return this.opts.ownerOf
      ? this.opts.ownerOf(session)
      : (session?.userId ?? "anonymous");
  }

  /** run fn after every earlier operation on the same id has finished */
  private lock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => {});
    this.locks.set(id, tail);
    tail.then(() => {
      if (this.locks.get(id) === tail) this.locks.delete(id);
    });
    return run;
  }

  private async readJson(p: string): Promise<Record_ | null> {
    try {
      return JSON.parse(await fs.readFile(p, "utf8"));
    } catch {
      return null;
    }
  }

  private async existingOwner(id: string): Promise<string | null> {
    const done = await this.readJson(this.metaPath(id));
    if (done) return done.owner;
    const partial = await this.readJson(
      path.join(this.partsDir(id), "meta.json"),
    );
    return partial?.owner ?? null;
  }

  private async writeAtomic(p: string, data: Uint8Array | string) {
    const tmp = `${p}.${randomBytes(6).toString("hex")}.tmp`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, p);
  }

  /* ---------------- authorization ---------------- */

  /** Plug into the Router's `authorize` (combine it with your own login check). */
  authorize = async (info: {
    action: "upload" | "delete";
    id: string;
    session: Session;
  }): Promise<boolean> => {
    let id: string;
    try {
      id = this.safeId(info.id);
    } catch {
      return false;
    }
    const existing = await this.existingOwner(id);
    return existing === null || existing === this.owner(info.session);
  };

  /* ---------------- hooks ---------------- */

  readonly hooks = {
    upload: (
      chunk: Uint8Array,
      index: number,
      meta: FileMeta,
      session?: Session,
    ) => this.upload(chunk, index, meta, session),
    delete: (id: string, session?: Session) => this.delete(id, session),
  };

  /** Idempotent per (meta.id, index): a retried chunk just overwrites itself. */
  async upload(
    chunk: Uint8Array,
    index: number,
    meta: FileMeta,
    session?: Session,
  ) {
    const id = this.safeId(meta.id);

    await this.lock(id, async () => {
      const owner = this.owner(session);
      const existing = await this.existingOwner(id);
      if (existing !== null && existing !== owner) throw new Error("Forbidden");

      const pdir = this.partsDir(id);
      await fs.mkdir(pdir, { recursive: true });

      const recordPath = path.join(pdir, "meta.json");
      if (!(await this.readJson(recordPath))) {
        const record: Record_ = { owner, meta, createdAt: Date.now() };
        await this.writeAtomic(recordPath, JSON.stringify(record));
      }

      await this.writeAtomic(path.join(pdir, String(index)), chunk);

      const have = new Set(
        (await fs.readdir(pdir)).filter((n) => /^\d+$/.test(n)).map(Number),
      );
      for (let i = 0; i < meta.totalChunks; i++) {
        if (!have.has(i)) return; // not complete yet
      }

      await this.assemble(id, meta, owner);
    });
  }

  private async assemble(id: string, meta: FileMeta, owner: string) {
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
    } finally {
      await handle.close();
    }

    if (size !== meta.size) {
      await fs.rm(tmp, { force: true });
      await fs.rm(pdir, { recursive: true, force: true });
      throw new Error(`Assembled size ${size} != declared ${meta.size}`);
    }

    await fs.rename(tmp, final);
    const record: Record_ = { owner, meta, createdAt: Date.now() };
    await this.writeAtomic(this.metaPath(id), JSON.stringify(record));
    await fs.rm(pdir, { recursive: true, force: true });

    await this.opts.onComplete?.({ id, path: final, meta, owner });
  }

  async delete(id: string, session?: Session) {
    const safe = this.safeId(id);

    await this.lock(safe, async () => {
      const existing = await this.existingOwner(safe);
      if (existing === null) return; // nothing to delete
      if (existing !== this.owner(session)) throw new Error("Forbidden");

      await fs.rm(this.filePath(safe), { force: true });
      await fs.rm(this.metaPath(safe), { force: true });
      await fs.rm(this.partsDir(safe), { recursive: true, force: true });
    });
  }

  /* ---------------- cleanup ---------------- */

  /** Delete incomplete uploads that have not been touched for maxAgeMs. */
  async sweep(maxAgeMs = this.ttl): Promise<number> {
    const root = path.join(this.opts.dir, "parts");
    let names: string[];
    try {
      names = await fs.readdir(root);
    } catch {
      return 0;
    }

    let removed = 0;
    const now = Date.now();
    for (const name of names) {
      const dir = path.join(root, name);
      try {
        const stat = await fs.stat(dir); // mtime changes on every chunk write
        if (now - stat.mtimeMs > maxAgeMs) {
          await this.lock(name, () =>
            fs.rm(dir, { recursive: true, force: true }),
          );
          removed++;
        }
      } catch {
        /* removed meanwhile */
      }
    }
    return removed;
  }

  close() {
    if (this.timer) clearInterval(this.timer);
  }
}
