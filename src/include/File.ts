import crypto from "./crypto";

const KB = 1024;
const MB = 1024 * KB;

export const MIN_CHUNK_SIZE = 512 * KB;
export const MAX_CHUNK_SIZE = 10 * MB;
const TARGET_CHUNKS = 100; // aim for about this many chunks
const STEP = 256 * KB; // round to a clean size

export type FileMeta = {
  id: string;
  name: string;
  size: number;
  type: string;
  lastModified: number;
  chunkSize: number;
  totalChunks: number;
};

/** Auto chunk size: about TARGET_CHUNKS chunks, clamped to 512KB..10MB. */
export function getChunkSize(fileSize: number): number {
  const ideal = Math.ceil(fileSize / TARGET_CHUNKS);
  const rounded = Math.ceil(ideal / STEP) * STEP;
  return Math.min(MAX_CHUNK_SIZE, Math.max(MIN_CHUNK_SIZE, rounded));
}

export const totalChunks = (size: number, chunkSize = getChunkSize(size)) =>
  Math.max(1, Math.ceil(size / chunkSize));

/** ".png" / ".gz" / "" : lowercase alphanumeric only, max 16 chars. */
function getExt(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return ""; // no ext, dotfile, trailing dot
  const ext = name
    .slice(dot + 1)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 16);
  return ext ? `.${ext}` : "";
}

export async function createFileMeta(
  file: File,
  chunkSize?: number,
): Promise<FileMeta> {
  chunkSize = chunkSize ?? getChunkSize(file.size);
  return {
    id:
      (await crypto.hash(file.name + file.size + file.lastModified)) +
      getExt(file.name),
    name: file.name,
    size: file.size,
    type: file.type || "application/octet-stream",
    lastModified: file.lastModified,
    chunkSize,
    totalChunks: totalChunks(file.size, chunkSize),
  };
}

/** Lazy: one chunk in memory at a time. An empty file yields one empty chunk. */
export async function* chunkFile(
  file: File,
  chunkSize = getChunkSize(file.size),
  from = 0,
) {
  const total = totalChunks(file.size, chunkSize);
  for (let chunkIndex = from; chunkIndex < total; chunkIndex++) {
    const start = chunkIndex * chunkSize;
    const blob = file.slice(start, start + chunkSize);
    yield {
      chunk: new Uint8Array(await blob.arrayBuffer()),
      chunkIndex,
      total,
    };
  }
}

/**
 * Natural-looking progress: eases between real chunk completions using the
 * measured upload speed, and uses real per-chunk progress when available.
 */
export function createSmoothProgress(
  total: number,
  cb: (percent: number) => void,
) {
  let confirmed = 0; // bytes of finished chunks
  let inflight = 0; // size of current chunk
  let real = 0; // real bytes reported for the current chunk
  let speed = 0; // bytes/ms (EMA)
  let chunkStart = performance.now();
  let shown = 0;
  let last = -1;

  const timer = setInterval(() => {
    let sent = confirmed;
    if (inflight) {
      const guess = speed ? speed * (performance.now() - chunkStart) : 0;
      // never claim more than 95% of the chunk until it really finishes
      sent += Math.min(inflight * 0.95, Math.max(real, guess));
    }
    const target = Math.min(100, (sent / total) * 100);
    shown += (target - shown) * 0.2;
    const p = Math.min(100, Math.floor(shown));
    if (p !== last) cb((last = p));
  }, 80);

  return {
    start(bytes: number) {
      inflight = bytes;
      real = 0;
      chunkStart = performance.now();
    },
    real(p: number) {
      real = (inflight * p) / 100;
    },
    finish(bytes: number) {
      const s = bytes / Math.max(1, performance.now() - chunkStart);
      speed = speed ? speed * 0.6 + s * 0.4 : s;
      confirmed += bytes;
      inflight = 0;
    },
    stop(ok: boolean) {
      clearInterval(timer);
      if (ok) cb(100);
    },
  };
}
