export declare const HANDSHAKE_REQUIRED = "__HANDSHAKE_REQUIRED__";
export declare const ACTION_HEADER = "X-request-action";
export declare const SIGNATURE_HEADER = "X-sig";
export declare const FILE_META_HEADER = "X-file-meta";
export declare const FILE_CHUNK_HEADER = "X-file-chunk";
/** how far a request signature timestamp may drift from the server clock */
export declare const SIGNATURE_WINDOW_MS = 60000;
/** header size caps: reject before decrypting anything */
export declare const MAX_SIGNATURE_HEADER = 1024;
export declare const MAX_META_HEADER = 4096;
/** decompressed size cap for the small encrypted headers (signature, file meta) */
export declare const MAX_HEADER_PAYLOAD = 8192;
