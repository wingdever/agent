"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { createDeviceLinkRouter } from "../../../core/device-link/router.js";

test("device.info returns platform, version and capabilities", () => {
  const router = createDeviceLinkRouter({ protocolVersion: "1" });
  router.register("device.fs.read", () => ({}));
  const res = router.handle({ fn: "device.info", params: {}, callId: "1" });
  assert.equal(res.callId, "1");
  assert.equal(res.result.platform, "agent");
  assert.equal(res.result.protocolVersion, "1");
  assert.deepEqual(res.result.capabilities.sort(), ["device.fs.read", "device.info"]);
});

test("unknown command returns an error envelope, not a throw", () => {
  const router = createDeviceLinkRouter();
  const res = router.handle({ fn: "chat.send", params: {}, callId: "2" });
  assert.deepEqual(res, { callId: "2", error: "unknown command: chat.send" });
});

test("malformed request is rejected without throwing", () => {
  const router = createDeviceLinkRouter();
  assert.match(router.handle({ params: {} }).error, /fn must be a string/);
});

test("handler errors become error envelopes and keep callId", () => {
  const router = createDeviceLinkRouter({
    handlers: { "device.fs.read": () => { throw new Error("denied"); } },
  });
  const res = router.handle({ fn: "device.fs.read", callId: "7" });
  assert.deepEqual(res, { callId: "7", error: "denied" });
});

test("async handlers resolve to a result envelope", async () => {
  const router = createDeviceLinkRouter({
    handlers: { "device.ui.tree": async () => ({ ui: {} }) },
  });
  const res = await router.handle({ fn: "device.ui.tree", callId: "8" });
  assert.deepEqual(res, { callId: "8", result: { ui: {} } });
});
