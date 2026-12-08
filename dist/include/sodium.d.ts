import sodium from "libsodium-wrappers";
/** Idempotent libsodium init. */
export declare function initSodium(): Promise<void>;
export default sodium;
