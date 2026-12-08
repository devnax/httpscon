import sodium from "libsodium-wrappers";

let ready: Promise<void> | null = null;

/** Idempotent libsodium init. */
export function initSodium(): Promise<void> {
  if (!ready) ready = sodium.ready.then(() => undefined);
  return ready;
}

export default sodium;
