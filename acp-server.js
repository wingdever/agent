#!/usr/bin/env node
/**
 * Compatibility entry for ACP clients that still launch `acp-server.js`.
 *
 * It is now the bridge, not a second core: the actual implementation lives in
 * `acp-bridge.js` and talks to the running host over HTTP/SSE.
 */
import { runAcpBridge } from "./acp-bridge.js";

runAcpBridge().then((code) => {
  process.exitCode = code || 0;
}).catch((error) => {
  process.stderr.write("[acp] fatal: " + ((error && error.message) || String(error)) + "\n");
  process.exitCode = 1;
});
