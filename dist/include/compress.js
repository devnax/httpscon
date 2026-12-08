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
function inflateLimited(data, maxBytes) {
    if (data.length === 0)
        return new Uint8Array(0);
    const chunks = [];
    let total = 0;
    const inflate = new Inflate((chunk) => {
        total += chunk.length;
        if (total > maxBytes)
            throw new Error("Payload too large");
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
async function compressBuffer(input) {
    return deflateSync(pack(input));
}
async function decompressBuffer(input, maxBytes = DEFAULT_MAX_DECOMPRESSED) {
    return unpack(inflateLimited(input, maxBytes));
}
/* ================================
   String-level (URL-safe base64)
================================ */
async function compress(input) {
    await initSodium();
    const compressed = await compressBuffer(input);
    return sodium.to_base64(compressed, sodium.base64_variants.URLSAFE_NO_PADDING);
}
async function decompress(base64Str, maxBytes = DEFAULT_MAX_DECOMPRESSED) {
    await initSodium();
    const compressed = sodium.from_base64(base64Str, sodium.base64_variants.URLSAFE_NO_PADDING);
    return decompressBuffer(compressed, maxBytes);
}
const compresor = {
    compressBuffer,
    decompressBuffer,
    compress,
    decompress,
};
export default compresor;
