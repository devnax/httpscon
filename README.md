# Kryton

Kryton is a lightweight, end-to-end encrypted HTTP transport library for TypeScript applications.

It provides signed client requests, replay protection, sliding sessions, encrypted JSON bodies, chunked file uploads, resumable retry behavior, and disk-backed file storage.

## Features

- Authenticated encrypted requests using XSalsa20-Poly1305
- One-time request signatures with replay detection
- Automatic session handshakes and sliding session expiry
- Per-session request rate limiting
- Chunked browser uploads with retry and backoff
- Smooth upload progress reporting
- Automatic file metadata replacement in plain-object request bodies
- Disk storage with chunk assembly and owner enforcement
- Configurable session stores for single-node or distributed deployments
- Configurable handshake, body, file, and chunk limits
- Optional custom file storage hooks for S3, databases, or object stores

## How It Works

The client starts with a handshake:

1. The server creates a random session ID and 32-byte session key.
2. The session ID is stored in an HttpOnly, SameSite cookie.
3. The session key is returned to the browser and kept only in memory.
4. Each request is signed with the session key, HTTP method, path, timestamp, and nonce.
5. JSON request bodies are compressed, encrypted, and authenticated.
6. File chunks are streamed separately and bound to the signature by a chunk index and hash.

The server verifies the session, request signature, nonce, timestamp, request path, and rate limit before dispatching a route.

## Requirements

- Node.js 20 or newer
- TypeScript
- Express for the example server integration
- A secure HTTPS origin for production

## Installation

```bash
npm install kryton
```

## Quick Start

The library entry points are defined in `src` and published through the package exports:

- `kryton/client` — browser-side client
- `kryton/server` — Express-compatible server router and disk storage
- `kryton/compress` — compression utilities
- `kryton/crypto` — cryptographic utilities

### Server

Create an Express application and mount a Kryton router under `/api`:

```ts
import express from "express";
import { toRequest, toResponse } from "xanout/http";
import { Router } from "kryton/server";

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
import { Router } from "kryton/client";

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

The client supports `get`, `post`, `put`, `patch`, `delete`, and `head`.

## File Uploads

### Direct Upload

```ts
const progress = await router.uploadFile(file, (percent) => {
  console.log(`Upload: ${percent}%`);
});
```

`uploadFile` returns file metadata after every chunk has been stored:

```ts
type FileMeta = {
  id: string;
  name: string;
  size: number;
  type: string;
  lastModified: number;
  chunkSize: number;
  totalChunks: number;
};
```

### Upload Inside a Request

If a plain object request body contains a browser `File`, Kryton uploads it automatically and replaces the field with its `FileMeta` value:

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

If the request fails after a file is uploaded, the client attempts to delete the uploaded file.

## Server Configuration

```ts
const router = new Router("/api", {
  file: "./uploads",
  sessionTtl: 10 * 60 * 1000,
  handshakeLimit: { max: 30, windowMs: 60_000 },
  rateLimit: { max: 1000, windowMs: 60_000 },
  secureCookies: true,
  limits: {
    maxChunkSize: 10 * 1024 * 1024,
    maxFileSize: 10 * 1024 * 1024 * 1024,
    maxTotalChunks: 10_000,
    maxBodyBytes: 1024 * 1024,
    maxDecompressedBytes: 8 * 1024 * 1024,
  },
});
```

| Option | Default | Description |
| --- | --- | --- |
| `file` | Required | Disk directory or custom upload/delete hooks |
| `sessionTtl` | 10 minutes | Sliding lifetime for a session |
| `handshakeLimit` | 30 per minute | New sessions allowed per identified client |
| `rateLimit` | 1000 per minute | Requests allowed per session |
| `secureCookies` | `true` | Requires an HTTPS connection for session cookies |
| `store` | `MemorySessionStore` | Shared or persistent session store implementation |
| `authorize` | Disk owner check for string storage | Authorization callback for upload and delete actions |
| `onHandshake` | Unset | Extra handshake gate such as captcha or invite validation |
| `clientId` | Framework IP | Client identifier used by handshake limiting |
| `limits` | See defaults above | Request, chunk, and file size limits |

## Authorization

For disk storage, a file is associated with the session's `userId` or the value `anonymous`.

```ts
import { DiskStorage, Router } from "kryton/server";

const storage = new DiskStorage({
  dir: "./uploads",
});

const router = new Router("/api", {
  file: storage.hooks,
  authorize: async ({ action, id, session }) => {
    if (action === "delete" && !session.userId) return false;
    return storage.authorize({ action, id, session });
  },
});
```

Call `setUser` after login to attach a user ID and rotate the session ID:

```ts
router.post("/login", async () => {
  // Verify credentials first.
  await router.setUser("user-123");
  return new Response("Logged in");
});

router.post("/logout", async () => {
  await router.logout();
  return new Response("Logged out");
});
```

## Custom File Storage

Implement upload and delete hooks for another storage provider:

```ts
const router = new Router("/api", {
  file: {
    async upload(chunk, index, meta, session) {
      // Store chunk by meta.id and index.
    },
    async delete(id, session) {
      // Delete the completed file and partial chunks.
    },
  },
  authorize: ({ action, id, session }) => {
    // Verify access before returning true.
    return true;
  },
});
```

Upload hooks should be idempotent for `(file ID, chunk index)` because clients retry failed chunks.

## Disk Storage

`DiskStorage` can assemble uploaded chunks and separate partial files from completed files:

```ts
const storage = new DiskStorage({
  dir: "./uploads",
  partTtlMs: 60 * 60 * 1000,
  cleanupIntervalMs: 10 * 60 * 1000,
  onComplete: async ({ id, path, meta, owner }) => {
    console.log(`Completed ${id}: ${path}`);
  },
});

// Stop its cleanup timer during shutdown or tests.
storage.close();
```

Stored layout:

```text
uploads/
├── parts/       Incomplete upload chunks
├── meta/        Completed file metadata
└── files/       Completed files
```

## Session Stores

The default `MemorySessionStore` is suitable for one process. Use a custom `SessionStore` when running multiple instances or when sessions must survive restarts:

```ts
const router = new Router("/api", {
  file: "./uploads",
  store: redisSessionStore,
});
```

A session store implements:

```ts
interface SessionStore {
  get(id: string): Session | undefined | Promise<Session | undefined>;
  set(session: Session): void | Promise<void>;
  delete(id: string): void | Promise<void>;
}
```

## Security Notes

- Deploy behind HTTPS in production.
- Keep `secureCookies` enabled for production deployments.
- Configure `authorize` before exposing file upload or delete endpoints.
- Use a trusted proxy header only in `clientId` if the proxy overwrites and validates it.
- The in-memory session store is not shared across processes.
- The server key is never stored in the browser; it remains in memory for the session.
- Request signatures include a timestamp window and are nonce-bound to prevent replay.
- The library is a transport layer; your application remains responsible for authentication, authorization, validation, and data retention policies.

## Building the Library

```bash
npm install
npm run build
```

| Command | Description |
| --- | --- |
| `npm run build` | Compile TypeScript declarations and JavaScript to `dist` |

## Project Structure

The `src` directory contains the complete library. The remaining files and directories are development examples and tooling.

```text
src/
├── client/       Public browser client
├── server/       Public server router and disk storage
└── include/      Shared cryptography, compression, files, and sessions
```

## Contributing

Contributions are welcome. Please keep changes focused, preserve public API compatibility, and add tests for security-sensitive behavior when applicable.

1. Fork the repository.
2. Create a feature branch.
3. Make your changes.
4. Run `npm run build`.
5. Open a pull request.

## License

Released under the [ISC License](https://opensource.org/license/isc-license-txt).
