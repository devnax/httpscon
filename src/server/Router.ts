import { Router as HttpRouter } from "xanout";
import crypto from "../include/crypto";
import { HANDSHAKE_REQUIRED } from "../include/constant";

type RouterConfig = {
  secret: string;
};

class Router extends HttpRouter {
  private config: RouterConfig;
  private basePath: string;

  constructor(basePath: string, config: RouterConfig) {
    super(basePath);

    this.config = config;
    this.basePath = basePath;

    this.#middleware();
    this.#handshake();
  }

  #hash() {
    return crypto.hash(this.basePath);
  }

  #middleware() {
    this.use(async (next) => {
      const ctx = this.context();
      ctx.headers.set("Content-Type", "application/octet-stream");

      if (ctx.method === "HEAD") {
        return await next();
      }

      const secret = await this.#hash();
      const handshake = ctx.cookies.get(secret);
      if (!handshake) {
        return ctx.send(HANDSHAKE_REQUIRED);
      }

      try {
        const _basepath = await crypto.decrypt(handshake, this.config.secret);
        if (_basepath !== this.basePath) {
          return ctx.error("Invalid handshake", 401);
        }

        const oriBody = ctx.body.bind(ctx);
        (ctx as any).body = async () => {
          const content = await oriBody();
          const buffer = new Uint8Array(content);
          return await crypto.decryptBuffer(buffer, secret);
        };

        await next();
      } catch (error) {
        console.error("Request decryption failed:", error);
        return ctx.error("Request decryption failed", 400);
      }
    });
  }

  #handshake() {
    return this.head("/:path", async () => {
      const ctx = this.context();
      const path = ctx.params.get("path");

      if (!path) {
        return ctx.error("Invalid handshake", 400);
      }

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
            maxAge: 30,
          },
        );

        return new Response(null, {
          status: 200,
          headers: {
            "Content-Type": "application/octet-stream",
          },
        });
      } catch (error) {
        console.error("Handshake failed:", error);

        return ctx.error("Invalid handshake", 400);
      }
    });
  }
}

export default Router;
