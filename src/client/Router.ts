import fetrix, { FetrixOptions } from "fetrix";
import crypto from "../include/crypto";
import { HANDSHAKE_REQUIRED } from "../include/constant";

export type RouterConfig = {
  secret?: string;
};

class Router {
  private config: RouterConfig;
  private basePath: string;
  private handshakePromise: Promise<void> | null = null;

  constructor(basePath: string, config?: RouterConfig) {
    this.config = config ?? {};
    this.basePath = basePath;
  }

  async #handshake(): Promise<void> {
    if (this.handshakePromise) {
      return this.handshakePromise;
    }

    this.handshakePromise = (async () => {
      const secret = await crypto.hash(this.basePath);
      const path = await crypto.encrypt(this.basePath, secret);

      const res = await fetrix(`${this.basePath}/${path}`, {
        method: "HEAD",
        withCredentials: true,
      });

      if (!res.ok) {
        throw new Error(`Handshake failed: ${res.status}`);
      }
    })();

    try {
      await this.handshakePromise;
    } finally {
      this.handshakePromise = null;
    }
  }

  async #request(
    path: string,
    options?: FetrixOptions,
    retry = true,
  ): Promise<any> {
    const secret = await crypto.hash(this.basePath);
    const requestOptions: any = {
      ...options,
      headers: {
        ...options?.headers,
      },
    };

    if (requestOptions.body != null) {
      requestOptions.body = await crypto.encryptBuffer(
        requestOptions.body,
        secret,
      );
      requestOptions.headers["Content-Type"] = "application/octet-stream";
    }

    try {
      const res = await fetrix(`${this.basePath}${path}`, {
        ...requestOptions,
        withCredentials: true,
      });

      if (!res.ok) {
        throw new Error(`Request failed: ${res.status}`);
      }

      const value = await res.text();

      if (value === HANDSHAKE_REQUIRED) {
        if (!retry) {
          throw new Error("Handshake failed");
        }

        await this.#handshake();
        return this.#request(path, options, false);
      }

      return value;
    } catch (error) {
      console.error("Request failed:", error);
      throw error;
    }
  }

  get(path: string, options?: FetrixOptions) {
    return this.#request(path, {
      ...options,
      method: "GET",
    });
  }

  post(path: string, options?: FetrixOptions) {
    return this.#request(path, {
      ...options,
      method: "POST",
    });
  }

  put(path: string, options?: FetrixOptions) {
    return this.#request(path, {
      ...options,
      method: "PUT",
    });
  }

  delete(path: string, options?: FetrixOptions) {
    return this.#request(path, {
      ...options,
      method: "DELETE",
    });
  }

  patch(path: string, options?: FetrixOptions) {
    return this.#request(path, {
      ...options,
      method: "PATCH",
    });
  }
}

export default Router;
