import fetrix from "fetrix";
import type {
  RouterClientOptions,
  RouterRequestOptions,
  InternalOptions,
  ClientSession,
} from "./types";
import crypto from "../include/crypto";
import {
  ACTION_HEADER,
  FILE_CHUNK_HEADER,
  FILE_META_HEADER,
  HANDSHAKE_REQUIRED,
  SIGNATURE_HEADER,
} from "../include/constant";
import {
  chunkFile,
  createFileMeta,
  createSmoothProgress,
  FileMeta,
} from "../include/file";
import { isPlainObject } from "../include/utils";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const toHeaderObject = (headers: any): Record<string, string> => {
  if (!headers) return {};
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    return Object.fromEntries(headers.entries());
  }
  return { ...headers };
};

class Router {
  private basePath: string;
  private session: ClientSession | null = null;
  private handshakePromise: Promise<void> | null = null;
  private chunkRetries: number;
  private retryDelay: number;

  constructor(basePath: string, options: RouterClientOptions = {}) {
    this.basePath = basePath.replace(/\/+$/, "");
    this.chunkRetries = options.chunkRetries ?? 2;
    this.retryDelay = options.retryDelay ?? 500;
  }

  /* ---------------- session ---------------- */

  #handshake(): Promise<void> {
    if (!this.handshakePromise) {
      this.handshakePromise = (async () => {
        const res = await fetrix(`${this.basePath}/handshake`, {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            [ACTION_HEADER]: "handshake",
          },
          withCredentials: true,
        });

        if (!res.ok) throw new Error(`Handshake failed: ${res.status}`);

        const data = JSON.parse(await res.text());
        if (!data || typeof data.key !== "string") {
          throw new Error("Handshake failed: bad response");
        }

        this.session = {
          key: data.key,
          ttl: data.ttl,
          skew: data.now - Date.now(),
          expiresAt: Date.now() + data.ttl,
        };
      })().finally(() => {
        this.handshakePromise = null;
      });
    }
    return this.handshakePromise;
  }

  /** Returns a live session, handshaking first when there is none or it is about to expire. */
  async #getSession(): Promise<ClientSession> {
    if (!this.session || Date.now() >= this.session.expiresAt - 5000) {
      await this.#handshake();
    }
    return this.session!;
  }

  /* ---------------- request ---------------- */

  async #request(path: string, options: InternalOptions = {}): Promise<any> {
    const { onFileProgress, chunk, ...fetchOptions } = options;
    const method: any = (fetchOptions.method ?? "GET").toUpperCase();
    const baseHeaders = toHeaderObject(fetchOptions.headers);

    const fileMetas: FileMeta[] = [];
    let payload: Record<string, any> | undefined; // encrypted per attempt
    const rawBody: any = chunk ? fetchOptions.body : undefined;

    try {
      // prepare once, outside the retry: upload files found in the body
      if (
        !chunk &&
        fetchOptions.body !== undefined &&
        fetchOptions.body !== null
      ) {
        if (!isPlainObject(fetchOptions.body)) {
          throw new Error("Body must be a plain object");
        }

        const copy: Record<string, any> = { ...fetchOptions.body }; // never mutate the caller's object
        for (const key of Object.keys(copy)) {
          if (typeof File !== "undefined" && copy[key] instanceof File) {
            const meta = await this.uploadFile(copy[key], (p) =>
              onFileProgress?.(key, p),
            );
            fileMetas.push(meta);
            copy[key] = meta;
          }
        }
        payload = copy;
      }

      // only this part is retried (a new session means a new key, so
      // signature and body are rebuilt on every attempt)
      let handshakes = 0;
      let replays = 0;
      for (;;) {
        const session = await this.#getSession();

        // the signature covers: time, method, path, a one-time nonce and,
        // for file chunks, the chunk index and a hash of the chunk bytes
        const signed: Record<string, any> = {
          t: Date.now() + session.skew,
          m: method,
          p: path.split("?")[0],
          n: await crypto.randomToken(12),
        };
        if (chunk) {
          signed.c = chunk.index;
          signed.h = await crypto.hashBytes(rawBody);
        }

        const headers: Record<string, string> = {
          ...baseHeaders,
          "Content-Type": "application/octet-stream",
          [SIGNATURE_HEADER]: await crypto.encrypt(signed, session.key),
        };

        let body: any = rawBody;
        if (chunk) {
          headers[ACTION_HEADER] = "file";
          headers[FILE_CHUNK_HEADER] = String(chunk.index);
          headers[FILE_META_HEADER] = await crypto.encrypt(
            chunk.meta,
            session.key,
          );
        } else if (payload) {
          body = await crypto.encryptBuffer(payload, session.key);
        }

        const res = await fetrix(`${this.basePath}${path}`, {
          ...fetchOptions,
          method,
          headers,
          body,
          withCredentials: true,
        });

        // 409 = the server saw this nonce already (e.g. the network layer re-sent
        // the request): sign again with a fresh nonce
        if (res.status === 409 && replays++ < 2) continue;

        if (!res.ok) throw new Error(`Request failed: ${res.status}`);

        const value = await res.text();

        if (value !== HANDSHAKE_REQUIRED) {
          if (this.session === session) {
            session.expiresAt = Date.now() + session.ttl; // sliding
          }
          return value;
        }

        if (handshakes++ >= 1) throw new Error("Handshake loop");
        if (this.session === session) this.session = null; // force a fresh session
      }
    } catch (error) {
      // any failure after files were uploaded: delete them (best effort)
      await Promise.all(
        fileMetas.map((m) => this.deleteFile(m.id).catch(() => {})),
      );
      throw error;
    }
  }

  /* ---------------- files ---------------- */

  async uploadFile(file: File, onProgress?: (progress: number) => void) {
    if (!(file instanceof File) || file.size === 0) {
      throw new Error("Invalid file");
    }

    await this.#getSession(); // handshake before the first chunk body is sent

    const meta = await createFileMeta(file);
    const progress = createSmoothProgress(meta.size, (p) => onProgress?.(p));
    let ok = false;

    try {
      for await (const { chunk, chunkIndex } of chunkFile(
        file,
        meta.chunkSize,
      )) {
        progress.start(chunk.byteLength);

        for (let attempt = 0; ; attempt++) {
          try {
            await this.#request(`/${encodeURIComponent(meta.id)}`, {
              method: "POST",
              body: chunk,
              chunk: { meta, index: chunkIndex },
              onProgress: (p: number) => progress.real(p),
            } as InternalOptions);
            break;
          } catch (error) {
            if (attempt >= this.chunkRetries) throw error;
            await sleep(2 ** attempt * this.retryDelay);
          }
        }

        progress.finish(chunk.byteLength);
      }

      ok = true;
      return meta;
    } catch (error) {
      await this.deleteFile(meta.id).catch(() => {}); // never hide the real error
      throw error;
    } finally {
      progress.stop(ok);
    }
  }

  async deleteFile(id: string) {
    return this.#request(`/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { [ACTION_HEADER]: "file" },
    });
  }

  /* ---------------- verbs ---------------- */

  get(path: string, options?: RouterRequestOptions) {
    return this.#request(path, { ...options, method: "GET" });
  }
  post(path: string, options?: RouterRequestOptions) {
    return this.#request(path, { ...options, method: "POST" });
  }
  put(path: string, options?: RouterRequestOptions) {
    return this.#request(path, { ...options, method: "PUT" });
  }
  delete(path: string, options?: RouterRequestOptions) {
    return this.#request(path, { ...options, method: "DELETE" });
  }
  head(path: string, options?: RouterRequestOptions) {
    return this.#request(path, { ...options, method: "HEAD" });
  }
  patch(path: string, options?: RouterRequestOptions) {
    return this.#request(path, { ...options, method: "PATCH" });
  }
}

export default Router;
