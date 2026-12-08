import { initSodium } from "./sodium";
export type EncryptInput = string | object | any[];
/** Random URL-safe string (default 32 random bytes). Use for session ids and keys. */
declare function randomToken(bytes?: number): Promise<string>;
declare function encryptBuffer(input: EncryptInput, secret: string): Promise<Uint8Array>;
/**
 * Returns null for any failure: wrong key, tampering, truncation, bad payload,
 * or a decompressed size above maxBytes (default 16MB).
 */
declare function decryptBuffer(box: Uint8Array, secret: string, maxBytes?: number): Promise<any | null>;
declare function encrypt(input: EncryptInput, secret: string): Promise<string>;
declare function decrypt(base64: string, secret: string, maxBytes?: number): Promise<any | null>;
declare function hash(str: string): Promise<string>;
declare function hashBytes(bytes: Uint8Array): Promise<string>;
declare function createToken(payload: Record<string, any>, secret: string, ttlMs?: number): Promise<string>;
declare function verifyToken(token: string, secret: string): Promise<{
    valid: boolean;
    payload?: any;
}>;
declare const crypto: {
    init: typeof initSodium;
    randomToken: typeof randomToken;
    encrypt: typeof encrypt;
    decrypt: typeof decrypt;
    encryptBuffer: typeof encryptBuffer;
    decryptBuffer: typeof decryptBuffer;
    hash: typeof hash;
    hashBytes: typeof hashBytes;
    createToken: typeof createToken;
    verifyToken: typeof verifyToken;
};
export default crypto;
