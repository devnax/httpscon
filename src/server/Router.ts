import { Router as HttpRouter } from "xanout";
import crypto from "../include/crypto";
import {
  ACTION_HEADER,
  FILE_CHUNK_HEADER,
  FILE_META_HEADER,
  HANDSHAKE_REQUIRED,
  MAX_HEADER_PAYLOAD,
  MAX_META_HEADER,
  MAX_SIGNATURE_HEADER,
  SIGNATURE_HEADER,
  SIGNATURE_WINDOW_MS,
} from "../include/constant";
import {
  chunkFile,
  createFileMeta,
  FileMeta,
  MAX_CHUNK_SIZE,
} from "../include/file";
import { MemorySessionStore, Session, SessionStore } from "../include/session";
import { DiskStorage } from "./storage";

export { MemorySessionStore };
export { DiskStorage } from "./storage";
export type { DiskStorageOptions } from "./storage";
export type { Session, SessionStore, FileMeta };

const MB = 1024 * 1024;

export type FileHooks = {
  /** store one chunk. Make it idempotent per (meta.id, index): clients retry. */
  upload: (
    chunk: Uint8Array,
    index: number,
    meta: FileMeta,
    session?: Session,
  ) => void | Promise<void>;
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
  handshakeLimit?: { max: number; windowMs: number };

  store?: SessionStore;
  /** sliding session lifetime in ms (default 10 minutes) */
  sessionTtl?: number;
  /** per-session request budget (default 1000 requests / minute) */
  rateLimit?: { max: number; windowMs: number };
  /** set false only for plain-http local development */
  secureCookies?: boolean;
  limits?: {
    maxChunkSize?: number; // bytes, default 10MB
    maxFileSize?: number; // bytes, default 10GB
    maxTotalChunks?: number; // default 10000
    maxBodyBytes?: number; // encrypted request body, default 1MB
    maxDecompressedBytes?: number; // body after decompression, default 8MB
  };
};

class Router extends HttpRouter {
  private config: RouterConfig;
  private basePath: string;
  private hooks: FileHooks;
  private authorizeFn?: RouterConfig["authorize"];
  /** the DiskStorage created for a string `file` option (undefined with custom hooks) */
  readonly storage?: DiskStorage;
  private store: SessionStore;
  private ttl: number;
  private rate: { max: number; windowMs: number };
  private hsLimit: { max: number; windowMs: number };
  private hsBuckets = new Map<string, { start: number; count: number }>();
  private secure: boolean;
  private limits: Required<NonNullable<RouterConfig["limits"]>>;
  private _cookieName: string | null = null;

  constructor(basePath: string, config: RouterConfig) {
    super(basePath);
    this.config = config;
    this.basePath = basePath;

    if (typeof config.file === "string") {
      this.storage = new DiskStorage({ dir: config.file });
      this.hooks = this.storage.hooks;
      this.authorizeFn = config.authorize ?? this.storage.authorize;
    } else {
      this.hooks = config.file;
      this.authorizeFn = config.authorize;
    }

    this.store = config.store ?? new MemorySessionStore();
    this.ttl = config.sessionTtl ?? 10 * 60 * 1000;
    this.rate = config.rateLimit ?? { max: 1000, windowMs: 60_000 };
    this.hsLimit = config.handshakeLimit ?? { max: 30, windowMs: 60_000 };
    this.secure = config.secureCookies ?? true;
    this.limits = {
      maxChunkSize: config.limits?.maxChunkSize ?? MAX_CHUNK_SIZE,
      maxFileSize: config.limits?.maxFileSize ?? 10 * 1024 * MB,
      maxTotalChunks: config.limits?.maxTotalChunks ?? 10000,
      maxBodyBytes: config.limits?.maxBodyBytes ?? 1 * MB,
      maxDecompressedBytes: config.limits?.maxDecompressedBytes ?? 8 * MB,
    };
    this.#middleware();
  }

  /* ---------------- helpers ---------------- */

  async #cookieName() {
    if (!this._cookieName) {
      this._cookieName =
        "sid_" + (await crypto.hash(this.basePath)).slice(0, 12);
    }
    return this._cookieName;
  }

  #cookieOptions(maxAgeSec: number) {
    return {
      httpOnly: true,
      secure: this.secure,
      sameSite: "strict" as const,
      maxAge: maxAgeSec,
    };
  }

  /** last non-empty path segment, url-decoded (works with or without the base path in pathname) */
  #lastSegment(): string {
    const ctx = this.context();
    const seg = ctx.pathname.split("/").filter(Boolean).pop() ?? "";
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  }

  /** Does the signed path match the path of this request (with or without the base path)? */
  #pathMatches(signed: string): boolean {
    const ctx = this.context();
    const clean = (x: string) => {
      let s = x.split("?")[0];
      try {
        s = decodeURIComponent(s);
      } catch {
        /* keep raw */
      }
      return s.replace(/\/+$/, "") || "/";
    };
    const want = clean(signed.startsWith("/") ? signed : "/" + signed);
    const got = clean(ctx.pathname);
    const base = this.basePath.replace(/\/+$/, "");
    return got === want || got === clean(base + want);
  }

  /**
   * Valid session AND a valid, fresh, single-use signature made with the session key.
   * Returns "replay" when the nonce was already used, null for anything else.
   */
  async #authenticate(): Promise<
    { session: Session; sig: any } | "replay" | null
  > {
    const ctx = this.context();
    const sid = ctx.cookies.get(await this.#cookieName());
    const header = ctx.headers.get(SIGNATURE_HEADER);
    if (!sid || !header || header.length > MAX_SIGNATURE_HEADER) return null;

    const session = await this.store.get(sid);
    if (!session || session.expires <= Date.now()) return null;

    // only a client that holds the session key can produce this
    const sig = await crypto.decrypt(header, session.key, MAX_HEADER_PAYLOAD);
    const now = Date.now();
    if (
      !sig ||
      sig.m !== ctx.method ||
      typeof sig.t !== "number" ||
      Math.abs(now - sig.t) > SIGNATURE_WINDOW_MS ||
      typeof sig.p !== "string" ||
      !this.#pathMatches(sig.p) ||
      typeof sig.n !== "string" ||
      sig.n.length < 8 ||
      sig.n.length > 64
    ) {
      return null;
    }

    // one-time nonce; remember it for as long as its timestamp could still be accepted
    session.nonces ??= {};
    for (const n in session.nonces) {
      if (now - session.nonces[n] > SIGNATURE_WINDOW_MS * 2)
        delete session.nonces[n];
    }
    if (session.nonces[sig.n] !== undefined) return "replay";
    session.nonces[sig.n] = now;

    return { session, sig };
  }

  #allow(session: Session): boolean {
    const now = Date.now();
    if (now - session.windowStart >= this.rate.windowMs) {
      session.windowStart = now;
      session.hits = 0;
    }
    return ++session.hits <= this.rate.max;
  }

  /** per-client limit on new sessions */
  #handshakeAllowed(ctx: any): boolean {
    const id = this.config.clientId ? this.config.clientId(ctx) : ctx.ip;
    const known = typeof id === "string" && id.length > 0;
    const key = known ? `c:${id}` : "unknown";
    // callers we cannot tell apart share one, larger, bucket
    const max = known ? this.hsLimit.max : this.hsLimit.max * 20;

    const now = Date.now();
    if (this.hsBuckets.size > 10_000) {
      for (const [k, b] of this.hsBuckets) {
        if (now - b.start >= this.hsLimit.windowMs) this.hsBuckets.delete(k);
      }
    }

    let bucket = this.hsBuckets.get(key);
    if (!bucket || now - bucket.start >= this.hsLimit.windowMs) {
      bucket = { start: now, count: 0 };
      this.hsBuckets.set(key, bucket);
    }
    return ++bucket.count <= max;
  }

  /** sliding expiry */
  async #touch(session: Session) {
    session.expires = Date.now() + this.ttl;
    await this.store.set(session);
    this.context().cookies.set(
      await this.#cookieName(),
      session.id,
      this.#cookieOptions(Math.floor(this.ttl / 1000)),
    );
  }

  /* ---------------- middleware ---------------- */

  #middleware() {
    this.use(async (next) => {
      const ctx = this.context();
      ctx.headers.set("Content-Type", "application/octet-stream");

      const action = ctx.headers.get(ACTION_HEADER);

      if (ctx.method === "POST" && action === "handshake") {
        return await this.#handshake();
      }

      const auth = await this.#authenticate();
      if (auth === "replay") return ctx.error("Replay", 409);
      if (!auth) return ctx.send(HANDSHAKE_REQUIRED); // client re-handshakes and retries

      const { session, sig } = auth;
      if (!this.#allow(session)) return ctx.error("Too many requests", 429);

      (ctx as any).session = session;
      (ctx as any).sig = sig;
      await this.#touch(session);

      const isChunk = ctx.method === "POST" && action === "file";
      const { maxBodyBytes, maxDecompressedBytes } = this.limits;

      // reject oversized bodies before reading them
      if (!isChunk) {
        const len = Number(ctx.headers.get("Content-Length"));
        if (Number.isFinite(len) && len > maxBodyBytes) {
          return ctx.error("Body too large", 413);
        }
      }

      const oriBody = ctx.body.bind(ctx);
      (ctx as any).body = async () => {
        const buffer = new Uint8Array(await oriBody());
        if (isChunk) return buffer; // raw file chunk; covered by the signed hash
        if (buffer.byteLength > maxBodyBytes) throw new Error("Body too large");
        const data = await crypto.decryptBuffer(
          buffer,
          session.key,
          maxDecompressedBytes,
        );
        if (data === null) throw new Error("Invalid body");
        return data;
      };

      try {
        if (isChunk) return await this.#upload(session);
        if (ctx.method === "DELETE" && action === "file") {
          return await this.#delete(session);
        }
        return await next();
      } catch (error) {
        console.error("Request failed:", error);
        return ctx.error("Request failed", 400);
      }
    });
  }

  async #handshake() {
    const ctx = this.context();

    if (!this.#handshakeAllowed(ctx))
      return ctx.error("Too many requests", 429);

    if (this.config.onHandshake && !(await this.config.onHandshake(ctx))) {
      return ctx.error("Forbidden", 403);
    }

    const now = Date.now();
    const session: Session = {
      id: await crypto.randomToken(32),
      key: await crypto.randomToken(32),
      createdAt: now,
      expires: now + this.ttl,
      data: {},
      hits: 0,
      windowStart: now,
      nonces: {},
    };
    await this.store.set(session);

    ctx.cookies.set(
      await this.#cookieName(),
      session.id,
      this.#cookieOptions(Math.floor(this.ttl / 1000)),
    );

    // the key travels only in this response, over TLS; the browser keeps it in memory
    return new Response(
      JSON.stringify({ key: session.key, ttl: this.ttl, now }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
      },
    );
  }

  /* ---------------- files ---------------- */

  async #upload(session: Session) {
    const ctx = this.context();
    const sig = (ctx as any).sig;
    const id = this.#lastSegment();
    const metaHeader = ctx.headers.get(FILE_META_HEADER);
    const chunkHeader = ctx.headers.get(FILE_CHUNK_HEADER);

    if (
      !id ||
      !metaHeader ||
      chunkHeader === null ||
      metaHeader.length > MAX_META_HEADER
    ) {
      return ctx.error("Invalid request", 400);
    }

    const meta: FileMeta | null = await crypto.decrypt(
      metaHeader,
      session.key,
      MAX_HEADER_PAYLOAD,
    );
    const { maxChunkSize, maxFileSize, maxTotalChunks } = this.limits;
    const index = Number(chunkHeader);

    const validMeta =
      !!meta &&
      meta.id === id &&
      typeof meta.name === "string" &&
      meta.name.length > 0 &&
      meta.name.length <= 255 &&
      Number.isInteger(meta.size) &&
      meta.size > 0 &&
      meta.size <= maxFileSize &&
      Number.isInteger(meta.chunkSize) &&
      meta.chunkSize > 0 &&
      meta.chunkSize <= maxChunkSize &&
      Number.isInteger(meta.totalChunks) &&
      meta.totalChunks >= 1 &&
      meta.totalChunks <= maxTotalChunks &&
      meta.totalChunks === Math.max(1, Math.ceil(meta.size / meta.chunkSize));

    if (!validMeta || !meta) return ctx.error("Invalid meta", 400);

    if (!Number.isInteger(index) || index < 0 || index >= meta.totalChunks) {
      return ctx.error("Invalid chunk", 400);
    }

    // the signature must have been made for exactly this chunk index
    if (sig?.c !== index) return ctx.error("Invalid signature", 400);

    // expected size of this exact chunk
    const expected =
      index < meta.totalChunks - 1
        ? meta.chunkSize
        : meta.size - meta.chunkSize * (meta.totalChunks - 1);

    // reject oversized bodies before reading them
    const contentLength = Number(ctx.headers.get("Content-Length"));
    if (Number.isFinite(contentLength) && contentLength > expected) {
      return ctx.error("Chunk too large", 413);
    }

    if (this.authorizeFn) {
      const allowed = await this.authorizeFn({
        action: "upload",
        id,
        session,
        ctx,
      });
      if (!allowed) return ctx.error("Forbidden", 403);
    }

    const chunk: Uint8Array = await ctx.body();
    if (chunk.byteLength !== expected) {
      return ctx.error("Invalid chunk size", 400);
    }

    // the chunk bytes must be the ones the client signed
    if (sig.h !== (await crypto.hashBytes(chunk))) {
      return ctx.error("Chunk integrity check failed", 400);
    }

    try {
      await this.hooks.upload(chunk, index, meta, session);
    } catch (error) {
      console.error("File upload hook failed:", error);
      return ctx.error("Upload failed", 500);
    }

    return ctx.success({ chunkIndex: index });
  }

  async #delete(session: Session) {
    const ctx = this.context();
    const id = this.#lastSegment();
    if (!id) return ctx.error("Invalid id", 400);

    if (this.authorizeFn) {
      const allowed = await this.authorizeFn({
        action: "delete",
        id,
        session,
        ctx,
      });
      if (!allowed) return ctx.error("Forbidden", 403);
    }

    try {
      await this.hooks.delete(id, session);
    } catch (error) {
      console.error("File delete hook failed:", error);
      return ctx.error("Delete failed", 500);
    }

    return ctx.success({ id });
  }

  /* ---------------- public API for your route handlers ---------------- */

  /** The session of the current request (inside a route handler). */
  getSession(): Session | undefined {
    return (this.context() as any).session;
  }

  /**
   * Attach a user to the current session (call after you verified the login).
   * Rotates the session id, which prevents session fixation.
   */
  async setUser(userId: string | undefined) {
    const session = this.getSession();
    if (!session) throw new Error("No session");

    const oldId = session.id;
    session.id = await crypto.randomToken(32);
    session.userId = userId;

    await this.store.delete(oldId);
    await this.store.set(session);
    this.context().cookies.set(
      await this.#cookieName(),
      session.id,
      this.#cookieOptions(Math.floor(this.ttl / 1000)),
    );
  }

  /** Destroy the current session. */
  async logout() {
    const session = this.getSession();
    if (session) await this.store.delete(session.id);
    this.context().cookies.set(
      await this.#cookieName(),
      "",
      this.#cookieOptions(0),
    );
  }

  /** Server-side upload of a File through the same hooks. */
  async uploadFile(file: File) {
    const meta = await createFileMeta(file);
    for await (const { chunk, chunkIndex } of chunkFile(file, meta.chunkSize)) {
      await this.hooks.upload(chunk, chunkIndex, meta);
    }
    return meta;
  }

  async deleteFile(id: string) {
    await this.hooks.delete(id);
  }

  /** Stop background timers (the storage cleanup). Call on shutdown or in tests. */
  close() {
    this.storage?.close();
  }
}

export default Router;
