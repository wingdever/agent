"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import defineChannelCommands from "../../../core/rpc/handlers/channels.js";

function setup({ channels = [], bindings = {}, agents = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "channel-rpc-"));
  const configFile = path.join(dir, "channels.json");
  const bindingsFile = path.join(dir, "bindings.json");
  const agentsDir = path.join(dir, "agents");
  fs.writeFileSync(configFile, JSON.stringify({ channels }));
  fs.writeFileSync(bindingsFile, JSON.stringify(bindings));
  agents.forEach((id) => {
    fs.mkdirSync(path.join(agentsDir, id), { recursive: true });
    fs.writeFileSync(path.join(agentsDir, id, "config.json"), JSON.stringify({ name: id }));
  });
  const core = { channelServices: new Map() };
  const rpc = new RpcRegistry(core);
  defineChannelCommands(rpc, { configFile, bindingsFile, agentsDir });
  return { core, rpc, dir, configFile, bindingsFile };
}

const fly = {
  id: "bot",
  platform: {
    basic: { type: "qq", enabled: true },
    credentials: {},
    options: {},
  },
  consumer: { basic: { enabled: true, servicePort: 18766 } },
};

test("channel.list is empty when no instances are configured", async () => {
  const { rpc } = setup();
  assert.deepEqual(await rpc.handle("channel.list", {}), []);
});

test("channel.list marks storage-only instances without a service endpoint", async () => {
  const ingest = {
    id: "ingest",
    platform: { basic: { type: "qq", enabled: true }, credentials: {}, options: {} },
    consumer: { basic: { enabled: false, servicePort: 18766 } },
  };
  const { rpc } = setup({ channels: [ingest] });
  const rows = await rpc.handle("channel.list", {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].instanceId, "ingest");
  assert.equal(rows[0].reason, "storage-only");
  assert.equal(rows[0].mode, "storage");
  assert.equal(rows[0].endpoint, null);
  assert.equal(rows[0].historyAvailable, false);
});

test("channel.list projects service instances with servicePort endpoints", async () => {
  const { rpc } = setup({ channels: [fly] });
  const rows = await rpc.handle("channel.list", {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].instanceId, "bot");
  assert.equal(rows[0].type, "qq");
  assert.equal(rows[0].endpoint, "http://127.0.0.1:18766");
  assert.equal(rows[0].messages, "unknown");
  assert.equal(rows[0].interactions, "disabled");
  assert.deepEqual(rows[0].features, []);
  assert.equal(rows[0].tokenPresent, false);
  assert.equal(rows[0].agent, null);
});

test("channel.list projects live service and listener state", async () => {
  const { core, rpc } = setup();
  core.channelServices.set("bot", {
    endpoint: "http://127.0.0.1:18767",
    features: ["messages", "interactions"],
    tokenPresent: true,
    listener: { state: "connected", interactionListener: { state: "connected" } },
  });
  const row = (await rpc.handle("channel.list", {}))[0];
  assert.equal(row.instanceId, "bot");
  assert.equal(row.endpoint, "http://127.0.0.1:18767");
  assert.equal(row.messages, "connected");
  assert.equal(row.interactions, "connected");
  assert.deepEqual(row.features, ["messages", "interactions"]);
  assert.equal(row.tokenPresent, true);
});

test("channel.list exposes the agent binding from the bindings file", async () => {
  const { rpc } = setup({ channels: [fly], bindings: { bot: "helper" } });
  const rows = await rpc.handle("channel.list", {});
  assert.equal(rows[0].agent, "helper");
});

test("setAgent writes the binding file and channel.list reads it back", async () => {
  const { rpc, bindingsFile } = setup({ channels: [fly], agents: ["helper"] });
  await assert.rejects(
    rpc.handle("channel.setAgent", { id: "bot", agent: "missing" }),
    /unknown agent/
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(bindingsFile, "utf8")), {});

  const bound = await rpc.handle("channel.setAgent", { id: "bot", agent: "helper" });
  assert.equal(bound.agent, "helper");
  assert.deepEqual(JSON.parse(fs.readFileSync(bindingsFile, "utf8")).bot, { mode: "agent", agent: "helper" });

  const unbound = await rpc.handle("channel.setAgent", { id: "bot", agent: null });
  assert.equal(unbound.agent, null);
  assert.equal(JSON.parse(fs.readFileSync(bindingsFile, "utf8")).bot, undefined);
});

test("setAgent rejects an instance not in the service config", async () => {
  const { rpc } = setup({ channels: [fly], agents: ["helper"] });
  await assert.rejects(
    rpc.handle("channel.setAgent", { id: "ghost", agent: "helper" }),
    /unknown channel/
  );
});

test("setResponse writes the response rule on the binding and channel.list exposes it", async () => {
  const { rpc, bindingsFile } = setup({
    channels: [fly],
    agents: ["helper"],
    bindings: { bot: { mode: "agent", agent: "helper", connected: true } },
  });
  const row = await rpc.handle("channel.setResponse", {
    id: "bot",
    response: {
      enabled: true,
      requireQuestion: true,
      requireAddressedToBot: true,
      botNames: ["alice"],
      semantic: { provider: "xf-yun", model: "spark-x2.6-4b", timeoutMs: 5000, onError: "deny" },
    },
  });
  assert.equal(row.response.requireQuestion, true);
  assert.equal(row.response.requireAddressedToBot, true);
  assert.deepEqual(row.response.botNames, ["alice"]);
  assert.equal(row.response.semantic.provider, "xf-yun");
  assert.equal(row.agent, "helper", "existing agent binding survives");
  const stored = JSON.parse(fs.readFileSync(bindingsFile, "utf8")).bot;
  assert.equal(stored.agent, "helper");
  assert.equal(stored.response.semantic.model, "spark-x2.6-4b");

  const listed = (await rpc.handle("channel.list", {}))[0];
  assert.equal(listed.response.semantic.onError, "deny");

  const cleared = await rpc.handle("channel.setResponse", { id: "bot", response: null });
  assert.equal(cleared.response, null);
  assert.equal(cleared.agent, "helper");
});

test("setResponse accepts storage-only instances and rejects invalid rules", async () => {
  const ingest = {
    id: "alice-qq",
    platform: { basic: { type: "qq", enabled: true }, credentials: {}, options: {} },
    consumer: { basic: { enabled: false, servicePort: 18766 } },
  };
  const { rpc } = setup({ channels: [ingest] });
  const row = await rpc.handle("channel.setResponse", {
    id: "alice-qq",
    response: { requireQuestion: true, requireAddressedToBot: true, botNames: ["alice"] },
  });
  assert.equal(row.reason, "storage-only");
  assert.equal(row.response.botNames[0], "alice");

  await assert.rejects(
    rpc.handle("channel.setResponse", { id: "alice-qq", response: { semantic: { onError: "nope" } } }),
    /onError/
  );
  await assert.rejects(
    rpc.handle("channel.setResponse", { id: "ghost", response: {} }),
    /unknown channel/
  );
});

test("lifecycle commands are gone; connect/disconnect exist", async () => {
  const { rpc } = setup();
  for (const name of ["channel.start", "channel.stop"]) {
    assert.equal(rpc.commands.has(name), false, `${name} must not be registered`);
  }
  assert.equal(rpc.commands.has("channel.reconnect"), true);
  assert.equal(rpc.commands.has("channel.disconnect"), true);
});

test("channel.serviceInfo reports repo path and connection counts", async () => {
  const { rpc } = setup({ channels: [fly] });
  const info = await rpc.handle("channel.serviceInfo", {});
  assert.equal(typeof info.repoPath, "string");
  assert.ok(info.repoPath.length > 0);
  assert.equal(info.instanceCount, 1);
  assert.equal(info.connectedCount, 0);
  assert.equal(typeof info.configFound, "boolean");
});
