/** default cap for decompressed data (protects against decompression bombs) */
export declare const DEFAULT_MAX_DECOMPRESSED: number;
declare function compressBuffer(input: any): Promise<Uint8Array>;
declare function decompressBuffer(input: Uint8Array, maxBytes?: number): Promise<any>;
declare function compress(input: any): Promise<string>;
declare function decompress(base64Str: string, maxBytes?: number): Promise<any>;
declare const compresor: {
    compressBuffer: typeof compressBuffer;
    decompressBuffer: typeof decompressBuffer;
    compress: typeof compress;
    decompress: typeof decompress;
};
export default compresor;
