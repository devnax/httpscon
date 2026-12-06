import fetrix, { FetrixOptions } from "fetrix";
import crypto from "../include/crypto";
import { HANDSHAKE_REQUIRED } from "../include/constant";
import {
  chunkFile,
  createFileMeta,
  createSmoothProgress,
  FileMeta,
} from "../include/file";
import { isPlainObject } from "../include/utils";

export type RouterRequestOptions = FetrixOptions & {
  /** progress (0-100) of each File found in the body, by its key */
  onFileProgress?: (key: string, percent: number) => void;
};

const CHUNK_RETRIES = 2;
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
  private handshakePromise: Promise<void> | null = null;
  private _hash: string | null = null;

  constructor(basePath: string) {
    this.basePath = basePath;
  }

  async #hash() {
    this._hash = this._hash ?? (await crypto.hash(this.basePath));
    return this._hash;
  }

  async #handshake(): Promise<void> {
    if (this.handshakePromise) return this.handshakePromise;

    this.handshakePromise = (async () => {
      const secret = await this.#hash();
      const path = await crypto.encrypt(this.basePath, secret);

      const res = await fetrix(`${this.basePath}/${encodeURIComponent(path)}`, {
        method: "HEAD",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-request-action": "handshake",
        },
        withCredentials: true,
      });

      if (!res.ok) throw new Error(`Handshake failed: ${res.status}`);
    })();

    try {
      await this.handshakePromise;
    } finally {
      this.handshakePromise = null;
    }
  }

  async #request(path: string, options?: RouterRequestOptions): Promise<any> {
    const { onFileProgress, ...fetchOptions } = options ?? {};
    const secret = await this.#hash();

    const headers = {
      ...toHeaderObject(fetchOptions.headers),
      "Content-Type": "application/octet-stream",
    };

    // file chunks are sent raw; everything else is encrypted
    const isFile = "X-file-meta" in headers;
    const fileMetas: FileMeta[] = [];
    let body: any = fetchOptions.body;

    try {
      // prepare once, outside the retry
      if (body && !isFile) {
        if (!isPlainObject(body))
          throw new Error("Body must be a plain object");

        const copy: Record<string, any> = { ...body }; // don't mutate the caller's object
        for (const key in copy) {
          if (copy[key] instanceof File) {
            const meta = await this.uploadFile(copy[key], (p) =>
              onFileProgress?.(key, p),
            );
            fileMetas.push(meta);
            copy[key] = meta;
          }
        }
        body = await crypto.encryptBuffer(copy, secret);
      }

      // only this part is retried
      for (let attempt = 0; ; attempt++) {
        const res = await fetrix(`${this.basePath}${path}`, {
          ...fetchOptions,
          headers,
          body,
          withCredentials: true,
        });

        if (!res.ok) throw new Error(`Request failed: ${res.status}`);

        const value = await res.text();
        if (value !== HANDSHAKE_REQUIRED) return value;

        if (attempt >= 1) throw new Error("Handshake loop");
        await this.#handshake();
      }
    } catch (error) {
      // any failure after files were uploaded: delete them (best effort)
      await Promise.all(
        fileMetas.map((m) => this.deleteFile(m.id).catch(() => {})),
      );
      throw error;
    }
  }

  async uploadFile(file: File, onProgress?: (progress: number) => void) {
    if (!(file instanceof File) || file.size === 0)
      throw new Error("Invalid file");

    await this.#handshake();

    const meta = await createFileMeta(file);
    const metaHeader = await crypto.encrypt(
      JSON.stringify(meta),
      await this.#hash(),
    );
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
            await this.post(`/${meta.id}`, {
              body: chunk,
              headers: {
                "X-file-meta": metaHeader,
                "X-file-chunk": chunkIndex.toString(),
                "X-request-action": "file",
              },
              onProgress: (p: number) => progress.real(p),
            });
            break;
          } catch (error) {
            if (attempt >= CHUNK_RETRIES) throw error;
            await sleep(2 ** attempt * 500);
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
    return this.delete(`/${id}`, {
      headers: {
        "X-request-action": "file",
      },
    });
  }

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
