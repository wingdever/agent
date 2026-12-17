"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { DeviceLinkSession, MemoryLinkPair } from "../../../core/device-link/session.js";
import { createDeviceLinkRouter } from "../../../core/device-link/router.js";

function endpoint(link, role, version = "1", events = [], handlers = {}) {
  const router = createDeviceLinkRouter({ protocolVersion: version, handlers });
  const session = new DeviceLinkSession({
    link, router, protocolVersion: version, role,
    onEvent: (e) => events.push(e),
  });
  return { session, router };
}

test("manual hello handshake brings both peers to ready", async () => {
  const pair = new MemoryLinkPair();
  const eventsA = [];
  const eventsB = [];
  const a = endpoint(pair.a, "initiator", "1", eventsA);
  const b = endpoint(pair.b, "responder", "1", eventsB);

  const hello = await a.session.connect();
  assert.equal(a.session.state, "ready");
  assert.equal(b.session.state, "ready");
  assert.ok(hello.capabilities.includes("device.info"));
  assert.ok(eventsA.some((e) => e.event === "connection.state" && e.data.state === "ready"));
  assert.ok(eventsB.some((e) => e.event === "connection.state" && e.data.state === "ready"));
});

test("version mismatch rejects the handshake", async () => {
  const pair = new MemoryLinkPair();
  const a = endpoint(pair.a, "initiator", "2");
  endpoint(pair.b, "responder", "1");
  await assert.rejects(() => a.session.connect(), /rejected|mismatch/i);
});

test("device.info works through the link after handshake", async () => {
  const pair = new MemoryLinkPair();
  const a = endpoint(pair.a, "initiator");
  endpoint(pair.b, "responder");
  await a.session.connect();
  const info = await a.session.call("device.info");
  assert.equal(info.platform, "agent");
  assert.ok(info.capabilities.includes("device.info"));
});

test("callId concurrency: out-of-order responses settle the right promise", async () => {
  const pair = new MemoryLinkPair();
  const events = [];
  // Responder with two slow handlers whose completion order is reversed.
  const handlers = {
    "device.slow.a": () => new Promise((resolve) => setTimeout(() => resolve({ which: "a" }), 20)),
    "device.slow.b": () => new Promise((resolve) => setTimeout(() => resolve({ which: "b" }), 1)),
  };
  const a = endpoint(pair.a, "initiator", "1", events);
  endpoint(pair.b, "responder", "1", [], handlers);
  await a.session.connect();

  let resolveDispatched;
  const dispatched = new Promise((r) => { resolveDispatched = r; });
  const pa = a.session.call("device.slow.a");
  const pb = a.session.call("device.slow.b");
  // Both requests are in flight at once.
  await new Promise((r) => setTimeout(r, 5));
  resolveDispatched();
  await dispatched;
  assert.deepEqual(await pb, { which: "b" }); // b finishes first
  assert.deepEqual(await pa, { which: "a" });
  assert.equal(a.session.pending.size, 0);
});

test("unknown command rejects via error envelope, link stays ready", async () => {
  const pair = new MemoryLinkPair();
  const a = endpoint(pair.a, "initiator");
  endpoint(pair.b, "responder");
  await a.session.connect();
  await assert.rejects(() => a.session.call("device.nope"), /unknown command/);
  assert.equal(a.session.state, "ready");
});

test("close rejects pending calls and emits closed", async () => {
  const pair = new MemoryLinkPair();
  const events = [];
  const a = endpoint(pair.a, "initiator", "1", events);
  // Responder handler that never settles keeps the call in flight.
  endpoint(pair.b, "responder", "1", [], {
    "device.hang": () => new Promise(() => {}),
  });
  await a.session.connect();
  const pendingCall = a.session.call("device.hang");
  a.session.close();
  await assert.rejects(() => pendingCall, /closed/);
  assert.ok(events.some((e) => e.data && e.data.state === "closed"));
});
