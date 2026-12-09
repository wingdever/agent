"use strict";

// The consumer listener gives up after a bounded number of consecutive failed
// connections instead of reconnecting forever. A successful connection resets
// the budget, so a service that restarts gets a fresh chance.

import test from "node:test";
import assert from "node:assert/strict";
import { createChannelListener, stopAllListeners } from "../../lib/channel-listen/index.js";

// schedule immediately resolves so the test does not wait reconnectDelayMs.
const immediate = (fn) => fn();

test("gives up after three consecutive failed connections", async () => {
  stopAllListeners();
  let attempts = 0;
  const logs = [];
  const listener = createChannelListener({
    endpoint: `http://retry-1-${Date.now()}`,
    instanceId: "bot",
    onMessage: () => {},
    fetchImpl: async () => { attempts += 1; throw new Error("fetch failed"); },
    schedule: immediate,
    log: (line) => logs.push(line),
  });
  await listener.start()._opened;

  assert.equal(attempts, 3, "stops after the default retry budget");
  assert.equal(listener.state, "failed");
  assert.equal(logs.filter((l) => l.includes("fetch failed")).length, 3);
  assert.equal(logs.filter((l) => l.includes("gave up")).length, 1);
  listener.stop();
});

test("maxRetries is configurable", async () => {
  stopAllListeners();
  let attempts = 0;
  const listener = createChannelListener({
    endpoint: `http://retry-2-${Date.now()}`,
    instanceId: "bot",
    onMessage: () => {},
    maxRetries: 2,
    fetchImpl: async () => { attempts += 1; throw new Error("down"); },
    schedule: immediate,
    log: () => {},
  });
  await listener.start()._opened;

  assert.equal(attempts, 2);
  assert.equal(listener.state, "failed");
  listener.stop();
});

test("a successful connection resets the failure budget", async () => {
  stopAllListeners();
  let attempts = 0;
  // First attempt succeeds (stream closes immediately), then three failures.
  const listener = createChannelListener({
    endpoint: `http://retry-3-${Date.now()}`,
    instanceId: "bot",
    onMessage: () => {},
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) {
        return {
          ok: true,
          body: { getReader: () => ({ read: async () => ({ done: true }), cancel() {} }) },
        };
      }
      throw new Error("fetch failed");
    },
    schedule: immediate,
    log: () => {},
  });
  await listener.start()._opened;

  assert.equal(attempts, 4, "1 success + 3 failures, not 3 total");
  assert.equal(listener.state, "failed");
  listener.stop();
});
