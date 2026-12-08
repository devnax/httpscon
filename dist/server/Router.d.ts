import { Router as HttpRouter } from "xanout";
import { FileMeta } from "../include/file";
import { Session } from "../include/session";
import { DiskStorage } from "./storage";
import { RouterConfig } from "./types";
declare class Router extends HttpRouter {
    #private;
    private config;
    private basePath;
    private hooks;
    /** the DiskStorage created for a string `file` option (undefined with custom hooks) */
    readonly storage?: DiskStorage;
    private store;
    private ttl;
    private rate;
    private hsLimit;
    private hsBuckets;
    private secure;
    private limits;
    private _cookieName;
    constructor(basePath: string, config: RouterConfig);
    /** The session of the current request (inside a route handler). */
    getSession(): Session | undefined;
    /**
     * Attach a user to the current session (call after you verified the login).
     * Rotates the session id, which prevents session fixation.
     */
    setUser(userId: string | undefined): Promise<void>;
    /** Destroy the current session. */
    logout(): Promise<void>;
    /** Server-side upload of a File through the same hooks. */
    uploadFile(file: File): Promise<FileMeta>;
    deleteFile(id: string): Promise<void>;
    /** Stop background timers (the storage cleanup). Call on shutdown or in tests. */
    close(): void;
}
export default Router;
