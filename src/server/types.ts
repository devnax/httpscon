import { FileMeta } from "../include/file";
import { Session, SessionStore } from "../include/session";

export type FileLimits = {
  maxChunkSize?: number; // bytes, default 10MB
  maxFileSize?: number; // bytes, default 10GB
  maxTotalChunks?: number; // default 10000
  maxBodyBytes?: number; // encrypted request body, default 1MB
  maxDecompressedBytes?: number; // body after decompression, default 8MB
};

export type FileHooks = {
  /** store one chunk. Make it idempotent per (meta.id, index): clients retry. */
  upload: (
    chunk: Uint8Array,
    index: number,
    meta: FileMeta,
    session?: Session,
  ) => void | Promise<void>;
  delete: (id: string, session?: Session) => void | Promise<void>;

  /**
   * Validation / authorization for file actions. Return false to answer 403.
   * Without it ANY client that can reach the endpoint may upload and delete,
   * so set it and check session.userId and file ownership.
   */
  validate?: (info: {
    action: "upload" | "delete";
    id: string;
    session: Session;
    ctx: any;
  }) => boolean | Promise<boolean>;

  /** size limits, see FileLimits for the defaults */
  limits?: FileLimits;
};

export type RouterConfig = {
  /**
   * Where files go.
   * - a string: a directory path. A DiskStorage is created for it automatically
   *   (chunks are assembled, sizes verified, owners isolated, stale parts swept).
   *   It is available as `router.storage`.
   * - an object: your own hooks (S3, database, ...) with optional validate and limits.
   */
  file: string | FileHooks;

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
};
