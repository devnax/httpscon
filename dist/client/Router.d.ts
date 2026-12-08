import type { RouterClientOptions, RouterRequestOptions } from "./types";
import { FileMeta } from "../include/file";
declare class Router {
    #private;
    private basePath;
    private session;
    private handshakePromise;
    private chunkRetries;
    private retryDelay;
    constructor(basePath: string, options?: RouterClientOptions);
    uploadFile(file: File, onProgress?: (progress: number) => void): Promise<FileMeta>;
    deleteFile(id: string): Promise<any>;
    get(path: string, options?: RouterRequestOptions): Promise<any>;
    post(path: string, options?: RouterRequestOptions): Promise<any>;
    put(path: string, options?: RouterRequestOptions): Promise<any>;
    delete(path: string, options?: RouterRequestOptions): Promise<any>;
    head(path: string, options?: RouterRequestOptions): Promise<any>;
    patch(path: string, options?: RouterRequestOptions): Promise<any>;
}
export default Router;
