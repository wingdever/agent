"use strict";

import test from "node:test";
import assert from "assert/strict";

import { run } from "../../../tools/channel/channels/run.js";
import { createRuntimeSlots } from "../../../core/policy/index.js";
import { withGrants } from "../../helpers/grants.js";
import { createFakeChannelManager } from "../../helpers/fake-channel-manager.js";

function setup(ids = ["bot"]) {
  const manager = createFakeChannelManager(ids);
  const exec = withGrants({ capabilities: createRuntimeSlots({ channels: manager }) }, ["slot.channel"]);
  return { manager, exec };
}

test("list reports every configured channel with its status", async () => {
  const { exec } = setup(["a", "b"]);
  const result = await run({ action: "list" }, exec);
  const parsed = JSON.parse(result.text);
  assert.deepEqual(parsed.map((entry) => entry.instanceId), ["a", "b"]);
  assert.deepEqual(parsed.map((entry) => entry.status), ["stopped", "stopped"]);
});

test("start opens the single configured channel and reports running", async () => {
  const { exec, manager } = setup(["bot"]);
  const result = await run({ action: "start" }, exec);
  const parsed = JSON.parse(result.text);
  assert.equal(parsed.status, "running");
  assert.equal(parsed.startedBy, "model");
  assert.equal(manager.status("bot").status, "running");
  assert.deepEqual(result.meta, { channel: "bot", action: "start" });
});

test("with several channels the id is required", async () => {
  const { exec } = setup(["a", "b"]);
  await assert.rejects(run({ action: "start" }, exec), /several channels are configured \(a, b\); pass "channel" explicitly/);
});

test("status and stop act on the named channel only", async () => {
  const { exec, manager } = setup(["a", "b"]);
  await run({ action: "start", channel: "b" }, exec);
  assert.equal(JSON.parse((await run({ action: "status", channel: "b" }, exec)).text).status, "running");
  assert.equal(JSON.parse((await run({ action: "status", channel: "a" }, exec)).text).status, "stopped");

  const stopped = JSON.parse((await run({ action: "stop", channel: "b" }, exec)).text);
  assert.equal(stopped.status, "stopped");
  assert.equal(manager.status("b").status, "stopped");
  assert.equal(manager.status("a").status, "stopped");
});

test("an unknown channel id fails with the known ids", async () => {
  const { exec } = setup(["bot"]);
  await assert.rejects(run({ action: "status", channel: "nope" }, exec), /unknown channel "nope" \(known: bot\)/);
});

test("without a channel capability the tool refuses instead of inventing one", async () => {
  const exec = withGrants({ capabilities: createRuntimeSlots() }, ["slot.channel"]);
  await assert.rejects(run({ action: "list" }, exec), /channel control is unavailable/);
  await assert.rejects(run({ action: "start" }, exec), /channel control is unavailable/);
});

test("an unknown action is rejected before touching state", async () => {
  const { exec, manager } = setup(["bot"]);
  await assert.rejects(run({ action: "restart" }, exec), /unknown action "restart"/);
  assert.equal(manager.status("bot").status, "stopped");
});
