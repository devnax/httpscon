import sodium from "libsodium-wrappers";
let ready = null;
/** Idempotent libsodium init. */
export function initSodium() {
    if (!ready)
        ready = sodium.ready.then(() => undefined);
    return ready;
}
export default sodium;
