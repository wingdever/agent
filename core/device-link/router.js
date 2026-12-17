"use strict";

// Independent command surface for device-link. It does not touch core.rpc and
// does not import any core subdomain: handlers are injected by the composition
// root. Envelope shapes follow agent-specs docs/v2/device-link/envelope.md.

function createDeviceLinkRouter({ protocolVersion = "1", handlers = {} } = {}) {
  const table = new Map(Object.entries(handlers));

  // Registered at skeleton stage; later stages add config/fs/ui handlers.
  if (!table.has("device.info")) {
    table.set("device.info", () => ({
      platform: "agent",
      protocolVersion,
      capabilities: [...table.keys()],
    }));
  }

  function capabilities() {
    return [...table.keys()];
  }

  // Returns a response envelope, never throws to the caller: protocol errors
  // are reported as {callId, error} so the link stays alive.
  function handle(request) {
    const callId = request && request.callId !== undefined ? request.callId : null;
    if (!request || typeof request.fn !== "string") {
      return { callId, error: "invalid request: fn must be a string" };
    }
    const handler = table.get(request.fn);
    if (!handler) {
      return { callId, error: `unknown command: ${request.fn}` };
    }
    const params = request.params && typeof request.params === "object" ? request.params : {};
    try {
      const result = handler(params);
      if (result && typeof result.then === "function") {
        return result.then(
          (value) => ({ callId, result: value === undefined ? {} : value }),
          (err) => ({ callId, error: String(err && err.message ? err.message : err) }),
        );
      }
      return { callId, result: result === undefined ? {} : result };
    } catch (err) {
      return { callId, error: String(err && err.message ? err.message : err) };
    }
  }

  function register(fn, handler) {
    if (typeof fn !== "string" || typeof handler !== "function") {
      throw new TypeError("register expects (fn: string, handler: function)");
    }
    table.set(fn, handler);
  }

  return { handle, register, capabilities, table, protocolVersion };
}

const __exports = { createDeviceLinkRouter };
export { createDeviceLinkRouter };
export default __exports;
