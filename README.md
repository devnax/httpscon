# httpseal

Website: [httpseal.devnax.com](https://httpseal.devnax.com)

httpseal is an application-layer encrypted HTTP transport for TypeScript. It adds signed and encrypted request bodies, replay protection, sliding sessions, rate limiting, and integrity-checked chunked file uploads on top of a standard HTTP server. A typed browser client and a server Router share the same wire protocol.

> httpseal encrypts and signs **requests**. It does not encrypt **responses** and it does not replace TLS. The session key is delivered in the handshake response, so always deploy over HTTPS.

## Table of Contents

- [Features](#features)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Installation](#installation)
- [Project Structure](#project-structure)
- [Quick Start](#quick-start)
- [Client Reference](#client-reference)
- [File Uploads](#file-uploads)
- [Server Reference](#server-reference)
- [File Storage](#file-storage)
- [Authorization](#authorization)
- [Session Management](#session-management)
- [Crypto and Token Utilities](#crypto-and-token-utilities)
- [Security Notes](#security-notes)
- [Contributing](#contributing)
- [License](#license)

## Features

- Encrypted request bodies using libsodium `secretbox` (XSalsa20-Poly1305), with MessagePack serialization and DEFLATE compression
- Per-request signatures, sealed with the session key, covering method, path, timestamp, and a one-time nonce
- Replay detection: a reused nonce is rejected with `409` and the client re-signs automatically
- Automatic handshake, sliding session expiry, and an HttpOnly, SameSite=Strict session cookie
- Per-session request rate limiting and per-client handshake limiting
- Chunked uploads with automatic chunk sizing, BLAKE2b integrity binding per chunk, per-chunk retry with exponential backoff, and smoothed progress reporting
- Automatic upload of `File` values found in plain-object request bodies
- Pluggable file storage: a built-in `DiskStorage` or your own hooks for S3, databases, or object stores
- Pluggable session stores for single-node or distributed deployments
- Configurable handshake, body, file, and chunk limits

## Architecture

### Handshake

1. The client sends `POST {basePath}/handshake` with `X-request-action: handshake`.
2. The server enforces the handshake limit and the optional `onHandshake` gate, then creates a session with a random 32-byte ID and a random 32-byte key. It saves the session in the `SessionStore`.
3. The server sets the session ID in an HttpOnly cookie named `sid_` followed by 12 characters derived from the base path. It responds with `{ key, ttl, now }` and `Cache-Control: no-store`.
4. The client keeps the key in memory only and records the clock skew between the server and itself, so signed timestamps match the server clock.
5. The client refreshes the session when it is within 5 seconds of expiry. If the server no longer recognises the session, it responds with the body `__HANDSHAKE_REQUIRED__` and the client handshakes again and retries once.

### Request Lifecycle

On the client, for each request:

1. Any `File` values in a plain-object body are uploaded first and replaced with their `FileMeta`.
2. The body is serialized with MessagePack, compressed with DEFLATE, and encrypted with the session key. Chunk uploads send raw bytes instead.
3. A signature `{ t, m, p, n }` (timestamp, method, path without query, 12-byte random nonce) is encrypted with the session key and sent in `X-sig`. Chunk signatures also include the chunk index `c` and the BLAKE2b hash `h` of the bytes.

On the server, before a route runs:

1. The session is looked up from the cookie. Missing or expired sessions receive `__HANDSHAKE_REQUIRED__`.
2. The signature header is decrypted and checked: the method matches, the timestamp is within ±60 seconds, the path matches, and the nonce has not been used. A reused nonce returns `409`.
3. The per-session rate limit is applied (`429` when exceeded).
4. The session expiry and cookie are slid forward.
5. The route runs. `ctx.body()` decrypts the request body within the configured size limits. Any error thrown by a route or hook is logged and returned as `400`.

### Wire Protocol Reference

| Name | Direction | Purpose |
| --- | --- | --- |
| `X-request-action` | Request | `handshake` creates a session; `file` marks a chunk upload or file delete |
| `X-sig` | Request | Encrypted signature: `{ t, m, p, n }`, plus `c` and `h` for chunks |
| `X-file-meta` | Request | Encrypted `FileMeta` for a chunk upload |
| `X-file-chunk` | Request | Zero-based chunk index |
| Session cookie | Both | Session ID; HttpOnly, SameSite=Strict, Secure by default |

| Status | Meaning |
| --- | --- |
| `200` with `__HANDSHAKE_REQUIRED__` | No valid session or signature; the client re-handshakes |
| `400` | Invalid request, signature, metadata, chunk, or body; or a route or hook error |
| `403` | Rejected by `onHandshake` or by `validate` |
| `409` | Nonce already used; the client re-signs with a new nonce |
| `413` | Body or chunk larger than allowed |
| `429` | Per-session rate limit or per-client handshake limit exceeded |
| `500` | A file upload or delete hook threw |

## Requirements

- Node.js 20 or newer for the server (the package uses `node:fs` and `node:crypto`)
- A browser environment with `fetch`, `File`, and `Blob.arrayBuffer()` for the client
- TypeScript (recommended; type declarations are included)
- HTTPS in production, since secure session cookies require it
- An HTTP server that can convert requests to the Fetch `Request` API. The examples use Express through `xanout/http`.

## Installation

```bash
npm install httpseal
```

## Project Structure

```text
src/
  index.ts            Root re-export of the client Router and types
  types.ts            Shared type exports
  client/
    Router.ts         Browser client: handshake, signing, chunked uploads, retries
    types.ts          Client option and session types
  server/
    Router.ts         Server router: middleware, authentication, uploads, sessions
    storage.ts        DiskStorage: chunk assembly, owner isolation, cleanup
    types.ts          RouterConfig, FileHooks, FileLimits
    index.ts          Server entry point
  include/
    constant.ts       Header names, signature window, header size caps
    crypto.ts         Key derivation, secretbox encryption, hashing, tokens
    compress.ts       MessagePack and DEFLATE with a decompression cap
    file.ts           FileMeta, chunk sizing, chunking, smooth progress
    session.ts        Session type, SessionStore interface, MemorySessionStore
    sodium.ts         Lazy libsodium initialisation
    utils.ts          Helpers
```

## Quick Start

The library entry points are defined in `src` and published through the package exports:

- `httpseal/client` — browser-side client
- `httpseal/server` — Express-compatible server router and disk storage
- `httpseal/compress` — compression utilities
- `httpseal/crypto` — cryptographic utilities

### Server

Create an Express application and mount an httpseal router under `/api`:

```ts
import express from "express";
import { toRequest, toResponse } from "xanout/http";
import { Router } from "httpseal/server";

const app = express();

const router = new Router("/api", {
  file: "./uploads",
  secureCookies: false, // Set to true in production over HTTPS
});

router.get("/example", () => {
  return new Response("Example route");
});

router.post("/example", async () => {
  const ctx = router.context();
  const body = await ctx.body();

  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });
});

app.use("/api", async (req, res, next) => {
  const response = await router.fetch(toRequest(req));

  if (response instanceof Response) {
    return toResponse(res, response);
  }

  next();
});

app.listen(3000, () => {
  console.log("Server running at http://localhost:3000");
});
```

### Client

```ts
import { Router } from "httpseal/client";

const router = new Router("/api", {
  chunkRetries: 2,
  retryDelay: 500,
});

const value = await router.post("/example", {
  body: {
    name: "Nax",
  },
});
```

The response is returned as the raw response body string, so parse JSON yourself:

```ts
const data = JSON.parse(value);
```

## Client Reference

```ts
const router = new Router("/api", {
  chunkRetries: 2, // retries per chunk (default 2)
  retryDelay: 500, // base backoff in ms (default 500)
});
```

| Method | Description |
| --- | --- |
| `get`, `post`, `put`, `patch`, `delete`, `head` | Send a signed request. `options` accepts the `fetrix` request options plus `body` and `onFileProgress`. |
| `uploadFile(file, onProgress?)` | Upload a `File` in chunks. Resolves to its `FileMeta`. `onProgress` receives 0–100. |
| `deleteFile(id)` | Delete a file uploaded by this client's session owner. |

Behaviour to be aware of:

- A non-2xx response rejects with `Request failed: <status>`.
- A `body` must be a plain object. Other values reject with `Body must be a plain object`.
- The client never mutates the caller's body. Files are replaced in a shallow copy.
- The session is established on the first request. A session that is about to expire is refreshed automatically.

## File Uploads

### Direct Upload

```ts
const meta = await router.uploadFile(file, (percent) => {
  console.log(`Upload: ${percent}%`);
});
```

`uploadFile` resolves only after every chunk has been stored. It returns the file metadata:

```ts
type FileMeta = {
  id: string;        // BLAKE2b hash of name, size, and lastModified, plus the lowercase extension
  name: string;
  size: number;
  type: string;      // falls back to application/octet-stream
  lastModified: number;
  chunkSize: number;
  totalChunks: number;
};
```

### Upload Inside a Request

If a plain-object request body contains a browser `File`, httpseal uploads it first and replaces the field with its `FileMeta`. The route then receives the metadata:

```ts
await router.post("/profile", {
  body: {
    displayName: "Nax",
    avatar: file,
  },
  onFileProgress: (key, percent) => {
    console.log(`${key}: ${percent}%`);
  },
});
```

If the request fails after files were uploaded, the client deletes those files on a best-effort basis.

### Chunking and Integrity

- **Chunk size** is chosen automatically to produce about 100 chunks, clamped between 512 KB and 10 MB and rounded to 256 KB steps. The server enforces the same 10 MB ceiling by default.
- **Integrity**: each chunk's signature includes its index and a BLAKE2b hash of its bytes. The server checks the exact expected length, the index, and the hash.
- **Retries**: a failed chunk is retried up to `chunkRetries` times with backoff of `retryDelay × 2^attempt`.
- **Failure handling**: if an upload fails, the client deletes the file. Uploads are not resumable across client calls. A new attempt starts again from chunk 0.
- **Progress** eases between chunk completions using measured throughput. It never claims more than 95% of an in-flight chunk until that chunk completes.

## Server Reference

### Configuration

```ts
import { DiskStorage, Router } from "httpseal/server";

const storage = new DiskStorage({
  dir: "./uploads",
  limits: {
    maxChunkSize: 10 * 1024 * 1024,
    maxFileSize: 10 * 1024 * 1024 * 1024,
    maxTotalChunks: 10_000,
    maxBodyBytes: 1024 * 1024,
    maxDecompressedBytes: 8 * 1024 * 1024,
  },
});

const router = new Router("/api", {
  file: storage.hooks,
  sessionTtl: 10 * 60 * 1000,
  handshakeLimit: { max: 30, windowMs: 60_000 },
  rateLimit: { max: 1000, windowMs: 60_000 },
  secureCookies: true,
});
```

| Option | Default | Description |
| --- | --- | --- |
| `file` | Required | A directory path (creates a `DiskStorage` and exposes it as `router.storage`) or a `FileHooks` object |
| `store` | `MemorySessionStore` | Session storage. Use a shared store when running more than one instance |
| `sessionTtl` | 10 minutes | Sliding session lifetime in milliseconds |
| `rateLimit` | 1000 per minute | Requests allowed per session |
| `handshakeLimit` | 30 per minute | New sessions allowed per client |
| `clientId` | `ctx.ip` | Returns the identifier used for handshake limiting. Callers with no identifier share one bucket with 20× the limit |
| `onHandshake` | Unset | Extra gate for session creation, such as a captcha or invite check. Return `false` to respond `403` |
| `secureCookies` | `true` | Sets the `Secure` flag on the session cookie. Set `false` only for plain-HTTP local development |

Size limits are not a `Router` option. They belong to the file hooks: pass `limits` to `DiskStorage`, or to a custom `FileHooks` object.

| Limit | Default | Enforced on |
| --- | --- | --- |
| `maxChunkSize` | 10 MB | Upload chunk size in metadata |
| `maxFileSize` | 10 GB | Declared file size |
| `maxTotalChunks` | 10,000 | Chunks per file |
| `maxBodyBytes` | 1 MB | Encrypted request body (`413` above this) |
| `maxDecompressedBytes` | 8 MB | Decrypted and decompressed request body |

Fixed protocol limits: the signature header is capped at 1 KB, the file meta header at 4 KB, and the decrypted header payload at 8 KB. The signature timestamp window is 60 seconds.

### Route Helpers

Inside a route handler:

| Member | Description |
| --- | --- |
| `router.getSession()` | The current request's `Session`, or `undefined` |
| `router.setUser(userId)` | Attach a user to the current session and rotate its ID to prevent session fixation |
| `router.logout()` | Delete the current session and clear its cookie |
| `router.uploadFile(file)` | Upload a `File` on the server through the configured hooks. It has no session and no `validate` check. |
| `router.deleteFile(id)` | Delete a file through the configured hooks |
| `router.storage` | The `DiskStorage` instance, when `file` was a directory path |
| `router.close()` | Stop the `DiskStorage` cleanup timer. Call on shutdown or in tests. |

```ts
router.post("/login", async () => {
  // Verify credentials before attaching the user.
  await router.setUser("user-123");
  return new Response("Logged in");
});

router.post("/logout", async () => {
  await router.logout();
  return new Response("Logged out");
});
```

## File Storage

### Hooks Contract

Every file backend implements `FileHooks`. Clients retry chunks, so `upload` must be idempotent for each `(meta.id, index)` pair.

```ts
type FileHooks = {
  upload(chunk: Uint8Array, index: number, meta: FileMeta, session?: Session): void | Promise<void>;
  delete(id: string, session?: Session): void | Promise<void>;
  validate?(info: { action: "upload" | "delete"; id: string; session: Session; ctx: any }): boolean | Promise<boolean>;
  limits?: FileLimits;
};
```

`validate` runs before each chunk upload and each delete. Returning `false` responds with `403`.

### Custom Storage

```ts
const router = new Router("/api", {
  file: {
    async upload(chunk, index, meta, session) {
      // Store the chunk under meta.id and index in your object store or database.
    },
    async delete(id, session) {
      // Remove the completed file and any partial chunks.
    },
    validate: ({ action, id, session }) => {
      // Return true only when the session may perform this action on this id.
      return Boolean(session.userId);
    },
    limits: { maxChunkSize: 5 * 1024 * 1024 },
  },
});
```

### DiskStorage

`DiskStorage` assembles chunks into files on local disk.

```ts
const storage = new DiskStorage({
  dir: "./uploads",
  partTtlMs: 60 * 60 * 1000,        // unfinished uploads are removed after 1 hour
  cleanupIntervalMs: 10 * 60 * 1000, // 0 disables the cleanup timer
  ownerOf: (session) => session?.userId ?? "anonymous",
  onComplete: async ({ id, path, meta, owner }) => {
    // Record name, type, and owner in your database here.
  },
});
```

| Option | Default | Description |
| --- | --- | --- |
| `dir` | Required | Directory for files. Created on first use. |
| `ownerOf` | `session.userId` or `"anonymous"` | Owner namespace for an upload |
| `onComplete` | Unset | Called when a file is fully received |
| `limits` | Router defaults | Size limits, as in the table above |
| `partTtlMs` | 1 hour | Age after which an untouched partial upload is removed |
| `cleanupIntervalMs` | 10 minutes | Cleanup frequency. `0` disables the timer. |

On-disk layout, flat and with no sub-folders:

```text
<dir>/<ownerTag>_<id>        finished file
<dir>/.up_<ownerTag>_<id>    upload in progress (pre-sized, chunks written at their offsets)
```

`ownerTag` is the first 16 hex characters of the SHA-256 of the owner. Each owner has its own namespace, so one user cannot read, overwrite, or delete another user's file, even with the same ID.

Partial uploads are held in memory. If the process restarts mid-upload, the next chunk gets an `Upload state lost` error and the client restarts the upload from chunk 0.

To read a finished file, use `storage.getPath(id, owner)`. It returns the path, or `null` if the file does not exist.

## Authorization

The default `validate` in `DiskStorage` only checks that the file ID is well-formed. It does not check who is calling. Set your own check before exposing upload or delete endpoints. Wrap the storage's hooks to keep the default ID check:

```ts
import { DiskStorage, Router } from "httpseal/server";

const storage = new DiskStorage({ dir: "./uploads" });

const router = new Router("/api", {
  file: {
    ...storage.hooks,
    validate: async (info) => {
      if (info.action === "delete" && !info.session.userId) return false;
      return storage.hooks.validate(info);
    },
  },
});
```

Sessions without a user all share the `anonymous` owner namespace. Require a `userId` in your check if files must be private to their uploader.

## Session Management

### Session

```ts
type Session = {
  id: string;                      // sent to the browser as an HttpOnly cookie; rotated by setUser
  key: string;                     // per-session secret; sent only in the handshake response
  createdAt: number;
  expires: number;
  userId?: string;                 // set with router.setUser()
  data: Record<string, unknown>;   // free-form data for your application
  hits: number;                    // rate-limit counter
  windowStart: number;
  nonces: Record<string, number>;  // recently used nonces, for replay detection
};
```

### SessionStore

```ts
interface SessionStore {
  get(id: string): Session | undefined | Promise<Session | undefined>;
  set(session: Session): void | Promise<void>;
  delete(id: string): void | Promise<void>;
}
```

The router calls `get` and `set` on every authenticated request, because it slides the expiry and records nonces. A custom store must persist the whole `Session` object, including `nonces`, and it must return `undefined` for expired sessions.

`MemorySessionStore` is the default. It holds up to 100,000 sessions, evicts the oldest one when full, and removes expired sessions every 60 seconds. It is per process and is lost on restart.

```ts
import { Router, type Session, type SessionStore } from "httpseal/server";

class RedisSessionStore implements SessionStore {
  constructor(private redis: any) {} // your Redis client

  async get(id: string): Promise<Session | undefined> {
    const raw = await this.redis.get(`session:${id}`);
    return raw ? (JSON.parse(raw) as Session) : undefined;
  }

  async set(session: Session): Promise<void> {
    await this.redis.set(`session:${session.id}`, JSON.stringify(session), {
      PXAT: session.expires,
    });
  }

  async delete(id: string): Promise<void> {
    await this.redis.del(`session:${id}`);
  }
}

const router = new Router("/api", {
  file: storage.hooks,
  store: new RedisSessionStore(redisClient),
});
```

## Crypto and Token Utilities

The `httpseal/crypto` and `httpseal/compress` entry points expose the primitives used by the protocol:

| Function | Description |
| --- | --- |
| `crypto.randomToken(bytes = 32)` | URL-safe random string |
| `crypto.hash(str)` | Alphanumeric BLAKE2b-256 digest |
| `crypto.encrypt(value, secret)` / `decrypt(token, secret, maxBytes?)` | MessagePack, DEFLATE, and secretbox, as a URL-safe string. `decrypt` returns `null` on any failure. |
| `crypto.encryptBuffer(value, secret)` / `decryptBuffer(bytes, secret, maxBytes?)` | The same, as raw bytes |
| `crypto.createToken(payload, secret, ttlMs?)` / `verifyToken(token, secret)` | Authenticated, optionally expiring tokens. `verifyToken` resolves to `{ valid, payload? }`. |
| `compress.compress` / `decompress` | MessagePack and DEFLATE as URL-safe base64 |

`decompress` and `decryptBuffer` default to a 16 MB output cap. Pass `maxBytes` to change it.

```ts
import crypto from "httpseal/crypto";

const token = await crypto.createToken({ userId: "user-123" }, process.env.TOKEN_SECRET!, 15 * 60 * 1000);
const { valid, payload } = await crypto.verifyToken(token, process.env.TOKEN_SECRET!);
```

## Security Notes

- **Use HTTPS in production.** Response bodies are not encrypted by httpseal, and the session key is delivered in the handshake response. TLS protects both.
- **Request bodies are encrypted and authenticated** with the per-session key. Each signature covers the method, path, timestamp, and a one-time nonce. Replayed nonces are rejected.
- **Session credentials**: the session ID is a random 32-byte value in an HttpOnly, SameSite=Strict cookie. The key lives in browser memory and is never written to cookies or storage. `setUser` rotates the ID to prevent session fixation.
- **Configure `validate` before exposing file endpoints.** Without it, any client that can reach the endpoints can upload and delete files.
- **Trust proxy headers only if your proxy overwrites them.** This applies to `clientId`, for example `cf-connecting-ip`.
- **Use a shared store for multiple instances.** `MemorySessionStore` is per process.
- **httpseal is a transport layer.** Your application is still responsible for authentication, authorization, input validation, and data retention.

## Contributing

Contributions are welcome. Please keep changes focused, preserve public API compatibility, and add tests for security-sensitive behavior when applicable.

1. Fork the repository.
2. Create a feature branch.
3. Make your changes.
4. Open a pull request.

## License

Released under the [ISC License](https://opensource.org/license/isc-license-txt).
