import { Context, Router as HttpRouter } from "xanout";
import crypto from "../include/crypto";
import { HANDSHAKE_REQUIRED } from "../include/constant";
import { chunkFile, createFileMeta, FileMeta } from "../include/file";

const MB = 1024 * 1024;
const COOKIE_MAX_AGE = 60 * 10; // sliding: refreshed on every valid request

export type RouterConfig = {
  secret: string;
  file: {
    upload: (
      chunk: Uint8Array,
      index: number,
      meta: FileMeta,
    ) => void | Promise<void>;
    delete: (id: string) => void | Promise<void>;
  };
  /** real auth / ownership check; return false to reject with 403 */
  authorize?: (info: {
    action: "upload" | "delete";
    id: string;
    ctx: Context;
  }) => boolean | Promise<boolean>;
  limits?: {
    maxChunkSize?: number; // bytes, default 10MB
    maxFileSize?: number; // bytes, default 10GB
    maxTotalChunks?: number; // default 10000
  };
};

class Router extends HttpRouter {
  private config: RouterConfig;
  private basePath: string;
  private _hash: string | null = null;
  private limits: Required<NonNullable<RouterConfig["limits"]>>;

  constructor(basePath: string, config: RouterConfig) {
    super(basePath);
    this.config = config;
    this.basePath = basePath;
    this.limits = {
      maxChunkSize: config.limits?.maxChunkSize ?? 10 * MB,
      maxFileSize: config.limits?.maxFileSize ?? 10 * 1024 * MB,
      maxTotalChunks: config.limits?.maxTotalChunks ?? 10000,
    };
    this.#middleware();
  }

  async #hash() {
    this._hash = this._hash ?? (await crypto.hash(this.basePath));
    return this._hash;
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

  async #validCookie(value: string): Promise<boolean> {
    try {
      return (
        (await crypto.decrypt(value, this.config.secret)) === this.basePath
      );
    } catch {
      return false;
    }
  }

  #middleware() {
    this.use(async (next) => {
      const ctx = this.context();
      ctx.headers.set("Content-Type", "application/octet-stream");

      const action = ctx.headers.get("X-request-action");
      const isFileChunk = ctx.method === "POST" && action === "file";

      const oriBody = ctx.body.bind(ctx);
      (ctx as any).body = async () => {
        const buffer = new Uint8Array(await oriBody());
        if (isFileChunk) return buffer; // raw file chunk, not encrypted
        return await crypto.decryptBuffer(buffer, await this.#hash());
      };

      if (ctx.method === "HEAD" && action === "handshake") {
        return await this.#handshake();
      }

      const secret = await this.#hash();
      const cookie = ctx.cookies.get(secret);
      if (!cookie || !(await this.#validCookie(cookie))) {
        return ctx.send(HANDSHAKE_REQUIRED); // client re-handshakes and retries
      }

      // sliding expiry
      ctx.cookies.set(secret, cookie, {
        httpOnly: true,
        secure: true,
        sameSite: "strict",
        maxAge: COOKIE_MAX_AGE,
      });

      try {
        if (isFileChunk) return await this.#upload();
        if (ctx.method === "DELETE" && action === "file")
          return await this.#delete();
        return await next();
      } catch (error) {
        console.error("Request failed:", error);
        return ctx.error("Request failed", 400);
      }
    });
  }

  async #handshake() {
    const ctx = this.context();
    const path = this.#lastSegment();
    if (!path) return ctx.error("Invalid handshake", 400);

    try {
      const secret = await this.#hash();
      const decryptedPath = await crypto.decrypt(path, secret);
      if (decryptedPath !== this.basePath) {
        return ctx.error("Invalid handshake", 400);
      }

      ctx.cookies.set(
        secret,
        await crypto.encrypt(this.basePath, this.config.secret),
        {
          httpOnly: true,
          secure: true,
          sameSite: "strict",
          maxAge: COOKIE_MAX_AGE,
        },
      );

      return new Response(null, {
        status: 200,
        headers: { "Content-Type": "application/octet-stream" },
      });
    } catch (error) {
      console.error("Handshake failed:", error);
      return ctx.error("Invalid handshake", 400);
    }
  }

  async #upload() {
    const ctx = this.context();
    const id = this.#lastSegment();
    const metaHeader = ctx.headers.get("X-file-meta");
    const chunkHeader = ctx.headers.get("X-file-chunk");

    if (!id || !metaHeader || chunkHeader === null) {
      return ctx.error("Invalid request", 400);
    }

    let meta: FileMeta;
    try {
      meta = JSON.parse(await crypto.decrypt(metaHeader, await this.#hash()));
    } catch {
      return ctx.error("Invalid meta", 400);
    }

    const { maxChunkSize, maxFileSize, maxTotalChunks } = this.limits;
    const index = Number(chunkHeader);

    const validMeta =
      meta &&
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

    if (!validMeta) return ctx.error("Invalid meta", 400);

    if (!Number.isInteger(index) || index < 0 || index >= meta.totalChunks) {
      return ctx.error("Invalid chunk", 400);
    }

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

    if (this.config.authorize) {
      const allowed = await this.config.authorize({
        action: "upload",
        id,
        ctx,
      });
      if (!allowed) return ctx.error("Forbidden", 403);
    }

    const chunk: Uint8Array = await ctx.body();
    if (chunk.byteLength !== expected) {
      return ctx.error("Invalid chunk size", 400);
    }

    try {
      await this.config.file.upload(chunk, index, meta);
    } catch (error) {
      console.error("File upload hook failed:", error);
      return ctx.error("Upload failed", 500);
    }

    return ctx.success({ chunkIndex: index });
  }

  async #delete() {
    const ctx = this.context();
    const id = this.#lastSegment();
    if (!id) return ctx.error("Invalid id", 400);

    if (this.config.authorize) {
      const allowed = await this.config.authorize({
        action: "delete",
        id,
        ctx,
      });
      if (!allowed) return ctx.error("Forbidden", 403);
    }

    try {
      await this.config.file.delete(id);
    } catch (error) {
      console.error("File delete hook failed:", error);
      return ctx.error("Delete failed", 500);
    }

    return ctx.success({ id });
  }

  // public methods (server-side use)
  async uploadFile(file: File) {
    const meta = await createFileMeta(file);
    for await (const { chunk, chunkIndex } of chunkFile(file, meta.chunkSize)) {
      await this.config.file.upload(chunk, chunkIndex, meta);
    }
    return meta;
  }

  async deleteFile(id: string) {
    await this.config.file.delete(id);
  }
}

export default Router;
