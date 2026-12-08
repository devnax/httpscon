export const HANDSHAKE_REQUIRED = "__HANDSHAKE_REQUIRED__";

export const ACTION_HEADER = "X-request-action";
export const SIGNATURE_HEADER = "X-sig";
export const FILE_META_HEADER = "X-file-meta";
export const FILE_CHUNK_HEADER = "X-file-chunk";

/** how far a request signature timestamp may drift from the server clock */
export const SIGNATURE_WINDOW_MS = 60_000;

/** header size caps: reject before decrypting anything */
export const MAX_SIGNATURE_HEADER = 1024;
export const MAX_META_HEADER = 4096;

/** decompressed size cap for the small encrypted headers (signature, file meta) */
export const MAX_HEADER_PAYLOAD = 8192;
