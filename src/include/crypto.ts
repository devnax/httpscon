import sodium, { initSodium } from "./sodium";
import compresor from "./compress";

export type EncryptInput = string | object | any[];

/* ================================
   Key derivation
   (any secret string -> 32 byte key)
================================ */
function deriveKey(secret: string): Uint8Array {
  return sodium.crypto_generichash(
    sodium.crypto_secretbox_KEYBYTES,
    sodium.from_string(secret),
    null,
  ) as Uint8Array;
}

/* ================================
   Random values
================================ */
/** Random URL-safe string (default 32 random bytes). Use for session ids and keys. */
async function randomToken(bytes = 32): Promise<string> {
  await initSodium();
  return sodium.to_base64(
    sodium.randombytes_buf(bytes),
    sodium.base64_variants.URLSAFE_NO_PADDING,
  );
}

/* ================================
   Encrypt / decrypt (buffer)
   msgpack -> deflate -> secretbox (XSalsa20-Poly1305)
================================ */
async function encryptBuffer(
  input: EncryptInput,
  secret: string,
): Promise<Uint8Array> {
  await initSodium();

  const key = deriveKey(secret);
  const nonce = sodium.randombytes_buf(
    sodium.crypto_secretbox_NONCEBYTES,
  ) as Uint8Array;

  const compressed = await compresor.compressBuffer(input);
  const cipher = sodium.crypto_secretbox_easy(
    compressed,
    nonce,
    key,
  ) as Uint8Array;

  const out = new Uint8Array(nonce.length + cipher.length);
  out.set(nonce);
  out.set(cipher, nonce.length);
  return out;
}

/**
 * Returns null for any failure: wrong key, tampering, truncation, bad payload,
 * or a decompressed size above maxBytes (default 16MB).
 */
async function decryptBuffer(
  box: Uint8Array,
  secret: string,
  maxBytes?: number,
): Promise<any | null> {
  await initSodium();

  const nonceSize = sodium.crypto_secretbox_NONCEBYTES;
  if (box.length <= nonceSize + sodium.crypto_secretbox_MACBYTES) return null;

  try {
    const key = deriveKey(secret);
    const nonce = box.subarray(0, nonceSize);
    const cipher = box.subarray(nonceSize);
    // throws on authentication failure
    const opened = sodium.crypto_secretbox_open_easy(
      cipher,
      nonce,
      key,
    ) as Uint8Array;
    return await compresor.decompressBuffer(opened, maxBytes);
  } catch {
    return null;
  }
}

/* ================================
   Encrypt / decrypt (URL-safe string)
================================ */
async function encrypt(input: EncryptInput, secret: string): Promise<string> {
  const buf = await encryptBuffer(input, secret);
  return sodium.to_base64(buf, sodium.base64_variants.URLSAFE_NO_PADDING);
}

async function decrypt(
  base64: string,
  secret: string,
  maxBytes?: number,
): Promise<any | null> {
  await initSodium();

  let box: Uint8Array;
  try {
    box = sodium.from_base64(base64, sodium.base64_variants.URLSAFE_NO_PADDING);
  } catch {
    return null;
  }
  return decryptBuffer(box, secret, maxBytes);
}

/* ================================
   Hash (URL-safe, alphanumeric)
================================ */
async function hash(str: string): Promise<string> {
  await initSodium();
  const digest = sodium.crypto_generichash(32, sodium.from_string(str), null);

  return sodium
    .to_base64(digest, sodium.base64_variants.URLSAFE_NO_PADDING)
    .replace(/[^a-zA-Z0-9]/g, "");
}

/* ================================
   Hash of raw bytes (URL-safe base64, 32 bytes of BLAKE2b)
   Used to bind a file chunk to its request signature.
================================ */
async function hashBytes(bytes: Uint8Array): Promise<string> {
  await initSodium();
  return sodium.to_base64(
    sodium.crypto_generichash(32, bytes, null),
    sodium.base64_variants.URLSAFE_NO_PADDING,
  );
}

/* ================================
   Tokens
   The payload is encrypted AND authenticated by secretbox, so no
   separate MAC is needed. Optional expiry.
================================ */
async function createToken(
  payload: Record<string, any>,
  secret: string,
  ttlMs?: number,
): Promise<string> {
  const body: Record<string, any> = { p: payload };
  if (ttlMs) body.exp = Date.now() + ttlMs;
  return encrypt(body, secret);
}

async function verifyToken(
  token: string,
  secret: string,
): Promise<{ valid: boolean; payload?: any }> {
  const data = await decrypt(token, secret);
  if (!data || typeof data !== "object" || !("p" in data))
    return { valid: false };
  if (typeof data.exp === "number" && data.exp < Date.now())
    return { valid: false };
  return { valid: true, payload: data.p };
}

const crypto = {
  init: initSodium,
  randomToken,
  encrypt,
  decrypt,
  encryptBuffer,
  decryptBuffer,
  hash,
  hashBytes,
  createToken,
  verifyToken,
};

export default crypto;
