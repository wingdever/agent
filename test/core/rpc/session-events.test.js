"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import { SessionEvents } from "../../../core/session-events/index.js";
import defineStorageCommands from "../../../core/rpc/handlers/storage.js";
import defineChatCommands from "../../../core/rpc/handlers/chat.js";
import defineInteractionCommands from "../../../core/rpc/handlers/interactions.js";

function fixture() {
  const sessionEvents = new SessionEvents();
  const rows = new Map([[1, { id: 1, workspace_id: 1, name: "A", updated_at: "t1" }]]);
  const store = {
    run: async (op, p = {}) => {
      if (op === "session.trajectory") return [{ id: 1, seq: 1, status: "succeeded", steps: [] }];
      if (op === "session.get") return rows.get(p.id) || null;
      if (op === "session.create") {
        const row = { id: 1, workspace_id: 1, name: "A", updated_at: "t1", ...p };
        rows.set(row.id, row);
        return row;
      }
      if (op === "session.update") {
        const row = Object.assign({}, rows.get(p.id), p);
        rows.set(row.id, row);
        return row;
      }
      if (op === "session.discard") {
        const row = Object.assign({}, rows.get(p.session_id), { discarded_at: "now" });
        rows.set(row.id, row);
        return row;
      }
      if (op === "session.branch") {
        const row = { id: 2, workspace_id: 1, name: "A", discarded_at: null, tail_message_id: p.from_message_id, updated_at: "t2" };
        rows.set(row.id, row);
        return row;
      }
      if (op === "session.delete" && p.hard) {
        rows.delete(p.id);
        return null;
      }
      if (op === "session.delete" || op === "session.restore") {
        const row = Object.assign({}, rows.get(p.id), { deleted_at: op === "session.delete" ? "now" : null });
        rows.set(p.id, row);
        return row;
      }
      return null;
    },
  };
  let interrupted = 0;
  const core = {
    sessionEvents,
    store,
    agent: {
      registry: { current: { sessionId: 1 } },
      get: () => ({ interrupt: () => { interrupted++; return true; } }),
      chat: async (ctx) => {
        ctx.onEvent({ type: "token", delta: "hi" });
        return { ok: true };
      },
    },
    interactions: {
      approve: (id, decision) => id === 7 && decision === "approve",
    },
  };
  const rpc = new RpcRegistry(core, { strict: false });
  defineStorageCommands(rpc);
  defineChatCommands(rpc);
  defineInteractionCommands(rpc);
  return { core, rpc, interrupted: () => interrupted };
}

function startSubscribe(rpc, params, uiId) {
  const events = [];
  let cancel = () => {};
  const promise = rpc.handle("session.subscribe", params, {
    uiId,
    onEvent: (e) => events.push(e),
    onCancel: (fn) => { cancel = fn; },
  });
  return { events, promise, cancel: () => cancel() };
}

test("session.subscribe emits snapshot first and fans out live events to other UIs only", async () => {
  const fx = fixture();
  const other = startSubscribe(fx.rpc, { session_id: 1 }, "phone");
  const initiator = startSubscribe(fx.rpc, { session_id: 1 }, "desktop");
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(other.events.length, 1);
  assert.equal(other.events[0].type, "sync-snapshot");
  assert.equal(other.events[0].trajectory.length, 1);
  assert.equal(initiator.events[0].type, "sync-snapshot");

  await fx.rpc.handle("chat.send", {
    sessionId: 1,
    messages: [{ role: "user", content: "hello" }],
  }, { uiId: "desktop" });

  const types = other.events.slice(1).map((e) => e.type);
  assert.deepEqual(types, ["message", "token"]);
  assert.equal(other.events[1].origin, "desktop");
  assert.equal(initiator.events.length, 1, "initiator receives no duplicate frames");

  other.cancel();
  initiator.cancel();
  await Promise.all([other.promise, initiator.promise]);
});

test("list subscribers receive trimmed session.upsert including deletions", async () => {
  const fx = fixture();
  const desktop = startSubscribe(fx.rpc, { workspace_id: 1 }, "desktop");
  const phone = startSubscribe(fx.rpc, {}, "phone");
  await Promise.resolve();
  await Promise.resolve();

  await fx.rpc.handle("session.create", { payload: { workspace_id: 1, name: "New", profile_snapshot: "big" } });
  await fx.rpc.handle("session.delete", { payload: { id: 1 } });

  assert.equal(desktop.events.length, 2);
  assert.equal(desktop.events[0].type, "session.upsert");
  assert.equal(desktop.events[0].session.name, "New");
  assert.equal("profile_snapshot" in desktop.events[0].session, false);
  assert.equal(desktop.events[1].session.deleted_at, "now");
  assert.deepEqual(phone.events.map((e) => e.session.deleted_at), desktop.events.map((e) => e.session.deleted_at));

  desktop.cancel();
  phone.cancel();
  await Promise.all([desktop.promise, phone.promise]);
});

test("session.delete ignores hard and broadcasts a deleted session.upsert", async () => {
  const fx = fixture();
  await fx.rpc.handle("session.create", { payload: { workspace_id: 1, name: "Doomed" } });
  const list = startSubscribe(fx.rpc, { workspace_id: 1 }, "phone");
  await Promise.resolve();
  await Promise.resolve();

  const result = await fx.rpc.handle("session.delete", { payload: { id: 1, hard: true } });
  assert.equal(result.deleted_at, "now", "soft delete result is broadcast");
  assert.equal(list.events.length, 1);
  assert.equal(list.events[0].session.deleted_at, "now");

  list.cancel();
  await list.promise;
});

test("interactions.approve broadcasts approval-resolved and chat.stop interrupts the session", async () => {
  const fx = fixture();
  const other = startSubscribe(fx.rpc, { session_id: 1 }, "phone");
  await Promise.resolve();
  await Promise.resolve();

  const answered = await fx.rpc.handle("interactions.approve", {
    payload: { id: 7, decision: "approve" },
  }, { uiId: "desktop" });
  assert.equal(answered, true);
  assert.deepEqual(other.events.slice(1), [{ type: "approval-resolved", id: 7, decision: "approve" }]);

  const stopped = await fx.rpc.handle("chat.stop", { payload: { session_id: 1 } });
  assert.deepEqual(stopped, { cancelled: true });
  assert.equal(fx.interrupted(), 1);

  other.cancel();
  await other.promise;
});

test("session.discard and session.branch broadcast the superseded tail and its replacement", async () => {
  const fx = fixture();
  const list = startSubscribe(fx.rpc, { workspace_id: 1 }, "phone");
  await Promise.resolve();
  await Promise.resolve();

  const discarded = await fx.rpc.handle("session.discard", { session_id: 1 });
  assert.equal(discarded.discarded_at, "now");
  const child = await fx.rpc.handle("session.branch", { session_id: 1, from_message_id: 7 });
  assert.equal(child.tail_message_id, 7);

  const upserts = list.events.filter((e) => e.type === "session.upsert");
  assert.deepEqual(upserts.map((e) => e.session.id), [1, 2]);
  assert.equal(upserts[0].session.discarded_at, "now");
  assert.equal(upserts[1].session.tail_message_id, 7);

  list.cancel();
  await list.promise;
});
