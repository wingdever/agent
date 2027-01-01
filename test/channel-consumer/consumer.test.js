"use strict";

// Shared consumer wiring: both launcher.js and host.js use createChannelConsumer,
// so a running channel-service instance yields an attached listener and a stopped
// or missing service is skipped without attaching anything.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createChannelConsumer } from "../../core/channel-consumer/index.js";

function health({ ok = true, status = "running", features = ["messages"] } = {}) {
  return {
    ok,
    status: ok ? 200 : 503,
    json: async () => ({ features, status: { instanceId: "alice-qq", status } }),
  };
}

function setup({ healthResponse = health(), bindings = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "consumer-wiring-"));
  const bindingsFile = path.join(dir, "channel-bindings.json");
  fs.writeFileSync(bindingsFile, JSON.stringify(bindings));
  const core = { store: { run: async () => null } };
  const attachCalls = [];
  const listeners = [];
  const consumer = createChannelConsumer({
    core,
    dataRoot: dir,
    targets: [{ id: "alice-qq", type: "qq", endpoint: "http://127.0.0.1:18768" }],
    historyTargets: [],
    attach: (coreArg, config) => {
      attachCalls.push({ coreArg, config });
      const listener = {
        stopped: false,
        closedHistory: false,
        stop() { this.stopped = true; },
        closeHistory() { this.closedHistory = true; },
      };
      listeners.push(listener);
      return listener;
    },
    fetchImpl: async () => healthResponse,
    bindingsFile,
    log: () => {},
  });
  return { core, dir, consumer, attachCalls, listeners };
}

test("createChannelConsumer wires core fields and attaches a running service", async () => {
  const { core, dir, consumer, attachCalls, listeners } = setup();
  try {
    assert.ok(core.channelServices instanceof Map);
    assert.ok(core.channelHistoryManager);
    assert.ok(core.channelConnections);

    await consumer.start();
    const entry = core.channelServices.get("alice-qq");
    assert.equal(entry.available, true);
    assert.equal(entry.connected, true);
    assert.equal(attachCalls.length, 1);
    assert.equal(attachCalls[0].coreArg, core);
    assert.equal(attachCalls[0].config.endpoint, "http://127.0.0.1:18768");
    assert.equal(attachCalls[0].config.instanceId, "alice-qq");

    consumer.stop();
    assert.equal(listeners[0].stopped, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("createChannelConsumer skips a stopped service without attaching", async () => {
  const { core, dir, consumer, attachCalls } = setup({
    healthResponse: health({ status: "stopped" }),
  });
  try {
    await consumer.start();
    const entry = core.channelServices.get("alice-qq");
    assert.equal(entry.available, false);
    assert.equal(entry.listener, null);
    assert.equal(attachCalls.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
