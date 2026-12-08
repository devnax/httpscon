export declare const MIN_CHUNK_SIZE: number;
export declare const MAX_CHUNK_SIZE: number;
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
export declare function getChunkSize(fileSize: number): number;
export declare const totalChunks: (size: number, chunkSize?: number) => number;
export declare function createFileMeta(file: File, chunkSize?: number): Promise<FileMeta>;
/** Lazy: one chunk in memory at a time. An empty file yields one empty chunk. */
export declare function chunkFile(file: File, chunkSize?: number, from?: number): AsyncGenerator<{
    chunk: Uint8Array<ArrayBuffer>;
    chunkIndex: number;
    total: number;
}, void, unknown>;
/**
 * Natural-looking progress: eases between real chunk completions using the
 * measured upload speed, and uses real per-chunk progress when available.
 */
export declare function createSmoothProgress(total: number, cb: (percent: number) => void): {
    start(bytes: number): void;
    real(p: number): void;
    finish(bytes: number): void;
    stop(ok: boolean): void;
};
