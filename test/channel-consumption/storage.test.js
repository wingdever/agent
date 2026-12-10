"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RpcRegistry } from "../../core/rpc/registry.js";
import defineChannelChatCommands from "../../core/rpc/handlers/channel-chat.js";
import defineChannelCommands from "../../core/rpc/handlers/channels.js";
import { discoverHistoryTargets } from "../../lib/channel-service/mode.js";
import { createChannelHistoryManager } from "../../lib/channel-history/manager.js";

function row(id, { exposed = true, port = 18766 } = {}) {
  return {
    id,
    platform: { basic: { type: "qq", enabled: true }, credentials: {}, options: {} },
    consumer: { basic: { enabled: exposed, servicePort: port } },
  };
}

function tempConfig(channels) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "storage-targets-"));
  const file = path.join(dir, "channels.json");
  fs.writeFileSync(file, JSON.stringify({ channels }));
  return { dir, file };
}

test("discoverHistoryTargets includes pure-ingest instances and computes paths", () => {
  const { dir, file } = tempConfig([row("live"), row("ingest", { exposed: false })]);
  try {
    const targets = discoverHistoryTargets({ env: {}, configFile: file, dataRoot: "/data" });
    assert.equal(targets.length, 2);
    assert.equal(targets.find((t) => t.id === "live").exposed, true);
    const ingest = targets.find((t) => t.id === "ingest");
    assert.equal(ingest.exposed, false);
    assert.equal(ingest.historyFile, path.join("/data", "channels", "history-ingest.db"));
    assert.equal(ingest.archiveDir, path.join("/data", "archive", "channel", "ingest"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("history manager caches readers per instance and closes them", async () => {
  const opened = [];
  const adapterFactory = async ({ file }) => {
    opened.push(file);
    return {
      all(sql, params = []) {
        if (String(sql).includes("GROUP BY")) {
          return [{ conversation_key: "C1", count: 2, last_at: "2026-12-01" }];
        }
        return [{
          payload: JSON.stringify({ eventId: "e1", messages: [{ role: "user", content: "hi" }] }),
          created_at: "2026-12-01",
        }];
      },
      run() {},
      close() {},
    };
  };
  const manager = createChannelHistoryManager({
    targets: [{ id: "ingest", historyFile: "history-ingest.db" }],
    adapterFactory,
  });
  assert.equal(manager.available("ingest"), true);
  assert.equal(manager.available("other"), false);
  assert.deepEqual(await manager.rows("ingest", "C1"), [
    { eventId: "e1", messages: [{ role: "user", content: "hi" }] },
  ]);
  assert.equal((await manager.conversations("ingest"))[0].conversationKey, "C1");
  await manager.rows("ingest", "C1");
  assert.equal(opened.length, 1, "reader is cached");
  manager.closeAll();
  assert.equal(manager.available("ingest"), true, "manager can reopen after close");
});

test("channel.history and conversations read from the manager for storage-only instances", async () => {
  const fakeManager = {
    available: (id) => id === "ingest",
    rows: async () => [{ eventId: "e1", messages: [{ role: "user", content: "stored" }] }],
    conversations: async () => [{ conversationKey: "C1", count: 1, lastAt: "now" }],
  };
  const core = { channelServices: new Map(), channelHistoryManager: fakeManager };
  const rpc = new RpcRegistry(core, { strict: false });
  defineChannelChatCommands(rpc);
  assert.equal((await rpc.handle("channel.history", { id: "ingest", conversationKey: "C1" }))[0].messages[0].content, "stored");
  assert.equal((await rpc.handle("channel.conversations", { id: "ingest" }))[0].conversationKey, "C1");
});

test("channel.list reports history availability from the manager", async () => {
  const { dir, file } = tempConfig([row("ingest", { exposed: false })]);
  try {
    const bindingsFile = path.join(dir, "bindings.json");
    fs.writeFileSync(bindingsFile, "{}");
    const core = {
      channelServices: new Map(),
      channelHistoryManager: { available: () => true },
    };
    const rpc = new RpcRegistry(core, { strict: false });
    defineChannelCommands(rpc, {
      configFile: file, bindingsFile, agentsDir: path.join(dir, "agents"),
    });
    const rows = await rpc.handle("channel.list", {});
    assert.equal(rows[0].reason, "storage-only");
    assert.equal(rows[0].historyAvailable, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
