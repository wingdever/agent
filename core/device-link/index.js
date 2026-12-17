"use strict";

// device-link core subdomain.
// - frame.js: length-prefixed framing + streaming reassembly
// - router.js: independent command surface (device.info at skeleton stage)
// - session.js: hello handshake, callId concurrency, event push
// - adb.js: adb-forward TCP link (phone loopback server)
// Only this file is the public surface; internal modules stay private.

import { createDeviceLinkRouter } from "./router.js";
import { DeviceLinkSession, MemoryLinkPair } from "./session.js";
import { encodeFrame, FrameDecoder, DEFAULT_MAX_FRAME } from "./frame.js";
import { createProviderHandlers } from "./providers.js";
import { createDeviceLinkManager } from "./manager.js";
import { openAdbLink, createAdbLinkFactory, removeAdbForward } from "./adb.js";
import { createFsHandlers } from "./fs.js";

function createDeviceLink({ link, protocolVersion = "1", role = "initiator", handlers = {}, onEvent } = {}) {
  const router = createDeviceLinkRouter({ protocolVersion, handlers });
  const session = new DeviceLinkSession({
    link,
    router,
    protocolVersion,
    role,
    onEvent: onEvent || (() => {}),
  });
  return { router, session, capabilities: router.capabilities };
}

const __exports = {
  createDeviceLink,
  createDeviceLinkRouter,
  DeviceLinkSession,
  MemoryLinkPair,
  encodeFrame,
  FrameDecoder,
  DEFAULT_MAX_FRAME,
  createProviderHandlers,
  openAdbLink,
  createAdbLinkFactory,
  removeAdbForward,
  createFsHandlers,
  createDeviceLinkManager,
};
export {
  createDeviceLink,
  createDeviceLinkRouter,
  DeviceLinkSession,
  MemoryLinkPair,
  encodeFrame,
  FrameDecoder,
  DEFAULT_MAX_FRAME,
  createProviderHandlers,
  openAdbLink,
  createAdbLinkFactory,
  removeAdbForward,
  createFsHandlers,
  createDeviceLinkManager,
};
export default __exports;
