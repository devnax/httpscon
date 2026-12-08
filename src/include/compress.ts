import { deflateSync, Inflate } from "fflate";
import { pack, unpack } from "msgpackr";
import sodium, { initSodium } from "./sodium";

/** default cap for decompressed data (protects against decompression bombs) */
export const DEFAULT_MAX_DECOMPRESSED = 16 * 1024 * 1024;

/**
 * Inflate with a hard output cap. The input is fed in small slices and the
 * output size is checked after every slice, so a "bomb" is stopped after a few
 * MB instead of being expanded to gigabytes first.
 */
function inflateLimited(data: Uint8Array, maxBytes: number): Uint8Array {
  if (data.length === 0) return new Uint8Array(0);

  const chunks: Uint8Array[] = [];
  let total = 0;
  const inflate = new Inflate((chunk) => {
    total += chunk.length;
    if (total > maxBytes) throw new Error("Payload too large");
    chunks.push(chunk);
  });

  const STEP = 4096;
  for (let i = 0; i < data.length; i += STEP) {
    const end = Math.min(i + STEP, data.length);
    inflate.push(data.subarray(i, end), end === data.length);
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/* ================================
   Buffer-level
================================ */
async function compressBuffer(input: any): Promise<Uint8Array> {
  return deflateSync(pack(input));
}

async function decompressBuffer(
  input: Uint8Array,
  maxBytes: number = DEFAULT_MAX_DECOMPRESSED,
): Promise<any> {
  return unpack(inflateLimited(input, maxBytes));
}

/* ================================
   String-level (URL-safe base64)
================================ */
async function compress(input: any): Promise<string> {
  await initSodium();
  const compressed = await compressBuffer(input);
  return sodium.to_base64(
    compressed,
    sodium.base64_variants.URLSAFE_NO_PADDING,
  );
}

async function decompress(
  base64Str: string,
  maxBytes: number = DEFAULT_MAX_DECOMPRESSED,
): Promise<any> {
  await initSodium();
  const compressed = sodium.from_base64(
    base64Str,
    sodium.base64_variants.URLSAFE_NO_PADDING,
  );
  return decompressBuffer(compressed, maxBytes);
}

const compresor = {
  compressBuffer,
  decompressBuffer,
  compress,
  decompress,
};

export default compresor;
