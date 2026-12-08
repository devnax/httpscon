import { FetrixOptions } from "fetrix";
import { FileMeta } from "../include/file";

export type RouterRequestOptions = FetrixOptions & {
  /** progress (0-100) of each File found in the body, by its key */
  onFileProgress?: (key: string, percent: number) => void;
};

export type RouterClientOptions = {
  /** retries per chunk before the upload fails (default 2) */
  chunkRetries?: number;
  /** base delay for chunk retry backoff in ms (default 500) */
  retryDelay?: number;
};

export type InternalOptions = RouterRequestOptions & {
  chunk?: { meta: FileMeta; index: number };
};

export type ClientSession = {
  key: string; // random per-session secret, kept in memory only
  ttl: number; // sliding session lifetime (ms)
  skew: number; // server clock - client clock (ms)
  expiresAt: number; // client-side estimate
};
