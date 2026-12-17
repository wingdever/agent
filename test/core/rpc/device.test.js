"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import defineDeviceCommands from "../../../core/rpc/handlers/device.js";
import {
  createDeviceLinkRouter, createProviderHandlers,
  createDeviceLinkManager, DeviceLinkSession, MemoryLinkPair,
} from "../../../core/device-link/index.js";
import { policyFor } from "../../../core/control-plane/policy.js";

function registryWith(core) {
  const rpc = new RpcRegistry(core);
  defineDeviceCommands(rpc);
  return rpc;
}

function makeManager(linkFactory) {
  const router = createDeviceLinkRouter({
    handlers: createProviderHandlers({
      readProviders: () => [{ name: "deepseek", api_key: "k" }],
      writeProviders: () => {},
    }),
  });
  return createDeviceLinkManager({ router, linkFactory });
}

test("device.status reports disconnected before connect", async () => {
  const rpc = registryWith({ deviceLink: makeManager(async () => { throw new Error("unused"); }) });
  const status = await rpc.handle("device.status");
  assert.equal(status.connected, false);
  assert.equal(status.state, "wait");
  assert.ok(status.localCapabilities.includes("device.info"));
});

test("device.call device.info returns a local placeholder while disconnected", async () => {
  const rpc = registryWith({ deviceLink: makeManager(async () => { throw new Error("unused"); }) });
  const info = await rpc.handle("device.call", { fn: "device.info" });
  assert.equal(info.connected, false);
  assert.match(info.note, /未连接/);
});

test("device.call rejects non-info commands while disconnected", async () => {
  const rpc = registryWith({ deviceLink: makeManager(async () => { throw new Error("unused"); }) });
  await assert.rejects(
    () => rpc.handle("device.call", { fn: "device.config.providers.get" }),
    /not connected/
  );
});

test("device.connect handshakes over the link and device.call reaches the peer", async () => {
  const pair = new MemoryLinkPair();
  // Responder peer serves device.info and provider get from its own router.
  const peerRouter = createDeviceLinkRouter({
    handlers: createProviderHandlers({
      readProviders: () => [{ name: "phone-llm", api_key: "pk" }],
      writeProviders: () => {},
    }),
  });
  new DeviceLinkSession({ link: pair.b, router: peerRouter, role: "responder", protocolVersion: "1" });

  const manager = makeManager(async () => pair.a);
  const rpc = registryWith({ deviceLink: manager });

  const status = await rpc.handle("device.connect");
  assert.equal(status.connected, true);
  const info = await rpc.handle("device.call", { fn: "device.info" });
  assert.equal(info.platform, "agent"); // peer's router platform
  const providers = await rpc.handle("device.call", {
    fn: "device.config.providers.get", params: { type: "llm" },
  });
  assert.deepEqual(providers, { providers: [{ name: "phone-llm", api_key: "pk" }] });

  const after = await rpc.handle("device.disconnect");
  assert.equal(after.connected, false);
});

test("device.connect surfaces link errors", async () => {
  const manager = makeManager(async () => { throw new Error("no device"); });
  const rpc = registryWith({ deviceLink: manager });
  await assert.rejects(() => rpc.handle("device.connect"), /no device/);
});

test("device.call requires fn and rejects unknown params", async () => {
  const rpc = registryWith({ deviceLink: makeManager(async () => { throw new Error("unused"); }) });
  await assert.rejects(() => rpc.handle("device.call", {}), /fn/);
  await assert.rejects(() => rpc.handle("device.call", { fn: "device.info", bogus: 1 }), /invalid params/);
});

test("device commands have correct policies", () => {
  assert.equal(policyFor("device.call").expose.remote, false);
  assert.equal(policyFor("device.status").kind, "read");
  assert.equal(policyFor("device.connect").expose.ui, true);
  assert.equal(policyFor("device.connect").expose.remote, false);
  assert.equal(policyFor("device.disconnect").kind, "write");
});
