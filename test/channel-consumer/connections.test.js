"use strict";

// A channel is connected only when its service answers /health as running.
// Unreachable services are recorded as unavailable and get no listener.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createConnectionManager } from "../../lib/channel-consumer/connections.js";

const TARGETS = [{ id: "bot-1", type: "qq", endpoint: "http://127.0.0.1:18766" }];

function healthResponse({ ok = true, status = "running", features = ["messages"] } = {}) {
  return {
    ok,
    status: ok ? 200 : 503,
    json: async () => ({
      features,
      status: { instanceId: "bot-1", status },
    }),
  };
}

function setup(health, { attachCalls = [], bindings = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conn-bindings-"));
  const bindingsFile = path.join(dir, "bindings.json");
  fs.writeFileSync(bindingsFile, JSON.stringify(bindings));
  const core = { channelServices: new Map() };
  const sessions = { resolve: async () => 1 };
  const attach = (coreArg, config) => {
    attachCalls.push(config);
    return { state: "open", stop() {}, closeHistory() {} };
  };
  const manager = createConnectionManager({
    core, targets: TARGETS, sessions, dataRoot: "/tmp", bindingsFile,
    attach, fetchImpl: async () => health, log: () => {},
  });
  return { core, manager, attachCalls, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("unreachable service is unavailable, no listener attached", async () => {
  const { core, manager, attachCalls } = setup(healthResponse({ status: "stopped" }));
  await manager.start();
  const entry = core.channelServices.get("bot-1");
  assert.equal(entry.available, false);
  assert.match(entry.reason, /service status "stopped"/);
  assert.equal(entry.listener, null);
  assert.equal(attachCalls.length, 0);
});

test("running service is available and gets a listener", async () => {
  const { core, manager, attachCalls } = setup(healthResponse());
  await manager.start();
  const entry = core.channelServices.get("bot-1");
  assert.equal(entry.available, true);
  assert.deepEqual(entry.features, ["messages"]);
  assert.ok(entry.listener);
  assert.equal(attachCalls.length, 1);
  assert.equal(attachCalls[0].endpoint, "http://127.0.0.1:18766");
});

test("reconnect attaches once the service comes up", async () => {
  let current = healthResponse({ status: "stopped" });
  // fetchImpl must be dynamic for this case; build with a mutable fetch.
  const core2 = { channelServices: new Map() };
  const calls = [];
  const manager2 = createConnectionManager({
    core: core2, targets: TARGETS, sessions: { resolve: async () => 1 }, dataRoot: "/tmp",
    attach: (coreArg, config) => { calls.push(config); return { state: "open", stop() {}, closeHistory() {} }; },
    fetchImpl: async () => current, log: () => {},
  });
  await manager2.start();
  assert.equal(core2.channelServices.get("bot-1").available, false);
  current = healthResponse();
  const result = await manager2.reconnect("bot-1");
  assert.deepEqual(result, { ok: true });
  assert.equal(core2.channelServices.get("bot-1").available, true);
  assert.equal(calls.length, 1);
});

test("reconnect on unknown instance fails", async () => {
  const { manager } = setup(healthResponse());
  const result = await manager.reconnect("ghost");
  assert.equal(result.ok, false);
  assert.match(result.error, /unknown channel/);
});

test("connected:false keeps a reachable instance detached until reconnect", async () => {
  const { core, manager, attachCalls, cleanup } = setup(healthResponse(), {
    bindings: { "bot-1": { mode: "agent", agent: null, connected: false } },
  });
  try {
    await manager.start();
    let entry = core.channelServices.get("bot-1");
    assert.equal(entry.available, true);
    assert.equal(entry.connected, false);
    assert.equal(entry.listener, null);
    assert.equal(attachCalls.length, 0, "disconnected instance gets no listener");

    const result = await manager.reconnect("bot-1");
    assert.deepEqual(result, { ok: true });
    entry = core.channelServices.get("bot-1");
    assert.equal(entry.connected, true);
    assert.ok(entry.listener);
    assert.equal(attachCalls.length, 1);

    const off = manager.disconnect("bot-1");
    assert.deepEqual(off, { ok: true });
    assert.equal(core.channelServices.get("bot-1").connected, false);
  } finally {
    cleanup();
  }
});

test("manual mode is reachable but gets no turn-running listener", async () => {
  const { core, manager, attachCalls, cleanup } = setup(healthResponse(), {
    bindings: { "bot-1": { mode: "manual", agent: null } },
  });
  try {
    await manager.start();
    const entry = core.channelServices.get("bot-1");
    assert.equal(entry.available, true);
    assert.equal(entry.mode, "manual");
    assert.equal(entry.listener, null);
    assert.equal(attachCalls.length, 0, "manual mode must not attach a turn listener");
  } finally {
    cleanup();
  }
});
