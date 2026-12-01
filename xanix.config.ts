import type { XanixConfig } from "xanix";
import react from "xanix/react";

const config: XanixConfig = {
  adapters: [react()],
  cache: {},
  apps: [{ dir: "apps" }],
};

export default config;
