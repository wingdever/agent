"use strict";

// DeviceLinkManager owns the optional connection and the in/out command
// surface. Outbound device.* commands go through the session to the phone;
// inbound requests from the phone are handled by the local router. The manager
// is the object mounted at core.deviceLink, replacing the bare router.
// The byte link is injected (core/index.js supplies the adb factory).

import { DeviceLinkSession } from "./session.js";

function createDeviceLinkManager({
  router,
  protocolVersion = "1",
  linkFactory = () => { throw new Error("no device-link factory injected"); },
} = {}) {
  if (!router || typeof router.handle !== "function") {
    throw new TypeError("device-link manager needs a router");
  }
  let session = null;
  let lastHandshake = null;
  let link = null;

  function status() {
    const state = session ? session.state : "wait";
    return {
      state,
      connected: state === "ready",
      peer: lastHandshake ? { capabilities: lastHandshake.capabilities || [] } : null,
      protocolVersion,
      localCapabilities: router.capabilities(),
    };
  }

  async function connect() {
    if (session && session.state === "ready") return status();
    if (session && session.state === "handshake") throw new Error("connect already in progress");
    if (session) { try { session.close(); } catch (_) { /* ignore */ } session = null; }

    link = await linkFactory();
    session = new DeviceLinkSession({
      link,
      router,
      protocolVersion,
      role: "initiator",
      onEvent: () => {},
    });
    try {
      lastHandshake = await session.connect();
    } catch (err) {
      try { session.close(); } catch (_) { /* ignore */ }
      session = null;
      link = null;
      throw err;
    }
    return status();
  }

  async function disconnect() {
    if (session) { try { session.close(); } catch (_) { /* ignore */ } }
    session = null;
    link = null;
    lastHandshake = null;
    return status();
  }

  // Outbound command to the phone. When not connected, device.info still
  // answers with a local placeholder so the UI can render status; everything
  // else requires a live session. Local inbound commands are not callable here.
  async function call(fn, params = {}) {
    if (session && session.state === "ready" && typeof session.call === "function") {
      return session.call(fn, params);
    }
    if (fn === "device.info") {
      return {
        platform: null,
        connected: false,
        protocolVersion,
        capabilities: router.capabilities(),
        note: "本机占位：USB transport 未连接",
      };
    }
    throw new Error("device not connected: call device.connect first");
  }

  return { status, connect, disconnect, call, get session() { return session; } };
}

const __exports = { createDeviceLinkManager };
export { createDeviceLinkManager };
export default __exports;
