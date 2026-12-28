"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import defineChatCommands from "../../../core/rpc/handlers/chat.js";

function fixture(store = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-preset-"));
  const agentsDir = path.join(dir, "agents");
  const botDir = path.join(agentsDir, "curator");
  fs.mkdirSync(botDir, { recursive: true });
  fs.writeFileSync(path.join(botDir, "config.json"), JSON.stringify({
    name: "采集", identity: "You are a source curator.", persona: "Terse.", model: "preset-model", effort: "high",
  }));
  fs.writeFileSync(path.join(botDir, "prompt"), "Collect sources.");
  fs.writeFileSync(path.join(botDir, "tools.json"), JSON.stringify(["read", "web_fetch"]));
  const hooks = [{ on: "model-call", slot: "after", target: "channel-send" }];
  fs.writeFileSync(path.join(botDir, "loops.json"), JSON.stringify(hooks));
  let captured = null;
  const rpc = new RpcRegistry({
    store,
    sessionEvents: { publish: () => {}, publishSessionRow: () => {} },
    agent: { chat: async (ctx) => { captured = ctx; return { ok: true }; } },
  });
  defineChatCommands(rpc, { agentsDir });
  return { dir, rpc, hooks, ctx: () => captured };
}

test("chat.send resolves a preset on the server and overrides caller toolNames", async () => {
  const fx = fixture();
  try {
    await fx.rpc.handle("chat.send", {
      messages: [{ role: "user", content: "go" }],
      agentId: "curator",
      toolNames: ["bash"],
      effort: "low",
    });
    const ctx = fx.ctx();
    assert.equal(ctx.identity, "You are a source curator.");
    assert.equal(ctx.persona, "Terse.");
    assert.equal(ctx.instructions, "Collect sources.");
    assert.deepEqual(ctx.toolNames, ["read", "web_fetch"], "preset allowlist wins");
    assert.deepEqual(ctx.loops, fx.hooks);
    assert.equal(ctx.model, "preset-model", "preset model used when caller omits one");
    assert.equal(ctx.effort, "low", "caller effort still wins");
    assert.equal(ctx.messages.length, 1);
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("chat.send maps toolsMode none and all without leaking caller toolNames", async () => {
  const fx = fixture();
  try {
    const allDir = path.join(fx.dir, "agents", "allbot");
    fs.mkdirSync(allDir, { recursive: true });
    fs.writeFileSync(path.join(allDir, "config.json"), JSON.stringify({
      name: "全集", identity: "all", toolsMode: "all",
    }));
    fs.writeFileSync(path.join(allDir, "tools.json"), JSON.stringify(["read"]));
    const noneDir = path.join(fx.dir, "agents", "nonebot");
    fs.mkdirSync(noneDir, { recursive: true });
    fs.writeFileSync(path.join(noneDir, "config.json"), JSON.stringify({
      name: "空集", identity: "none", toolsMode: "none",
    }));
    fs.writeFileSync(path.join(noneDir, "tools.json"), JSON.stringify(["read"]));

    await fx.rpc.handle("chat.send", {
      messages: [{ role: "user", content: "go" }], agentId: "allbot", toolNames: ["bash"],
    });
    assert.equal("toolNames" in fx.ctx(), false, "all omits toolNames so the runtime resolves the default set");

    await fx.rpc.handle("chat.send", {
      messages: [{ role: "user", content: "go" }], agentId: "nonebot", toolNames: ["bash"],
    });
    assert.deepEqual(fx.ctx().toolNames, [], "none overrides the caller and the saved list");
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("chat.send without agentId leaves caller params untouched", async () => {
  const fx = fixture();
  try {
    await fx.rpc.handle("chat.send", {
      messages: [{ role: "user", content: "hi" }],
      toolNames: ["bash"],
    });
    const ctx = fx.ctx();
    assert.deepEqual(ctx.toolNames, ["bash"]);
    assert.equal(ctx.loops, undefined);
    assert.equal(ctx.persona, undefined);
    assert.equal(ctx.instructions, undefined);
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test("chat.send without messages resumes the session tail and returns its pointers", async () => {
  const rows = new Map([[1, { id: 1, deleted_at: null, discarded_at: null }]]);
  const store = {
    run: async (op, p = {}) => {
      if (op === "session.get") return rows.get(p.id) || null;
      if (op === "session.tail") return { tail_message_id: 9, last_user_message_id: 7 };
      return null;
    },
  };
  const fx = fixture(store);
  try {
    const result = await fx.rpc.handle("chat.send", { sessionId: 1 });
    assert.equal(fx.ctx().resumeTail, true);
    assert.equal(fx.ctx().messages, undefined);
    assert.equal(result.tail_message_id, 9);
    assert.equal(result.last_user_message_id, 7);

    rows.set(2, { id: 2, deleted_at: null, discarded_at: "now" });
    await assert.rejects(
      fx.rpc.handle("chat.send", { sessionId: 2 }),
      /deleted or discarded/,
    );
    await assert.rejects(
      fx.rpc.handle("chat.send", {}),
      /messages is required/,
    );
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});
