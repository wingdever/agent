"use strict";

// Manual-mode chat RPCs: history views, send, and streaming inbound messages.

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { RpcRegistry } from "../../../core/rpc/registry.js";
import defineChannelChatCommands from "../../../core/rpc/handlers/channel-chat.js";

async function fakeService() {
  const requests = [];
  const subscribers = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams) });
    if (url.pathname === "/conversations") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, rows: [{ conversationKey: "C1", count: 2, lastAt: "now" }] }));
    }
    if (url.pathname === "/history") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: true, rows: [{ eventId: "e1", messages: [{ content: "hi" }] }] }));
    }
    if (url.pathname === "/proactive") {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        requests[requests.length - 1].body = JSON.parse(body);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, sent: true, acked: true }));
      });
      return;
    }
    if (url.pathname === "/messages/subscribe") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      subscribers.push(res);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    endpoint: `http://127.0.0.1:${server.address().port}`,
    requests,
    subscribers,
    publish: (frame) => {
      for (const res of subscribers) res.write(`data: ${JSON.stringify(frame)}\n\n`);
    },
    close: () => new Promise((resolve) => { for (const res of subscribers) res.end(); server.close(resolve); }),
  };
}

function setup(endpoint) {
  const core = { channelServices: new Map([["bot", { endpoint, available: true }]]) };
  const rpc = new RpcRegistry(core, { strict: false });
  defineChannelChatCommands(rpc);
  return rpc;
}

test("channel.conversations and channel.history proxy the service views", async () => {
  const svc = await fakeService();
  try {
    const rpc = setup(svc.endpoint);
    const conversations = await rpc.handle("channel.conversations", { id: "bot" });
    assert.equal(conversations[0].conversationKey, "C1");
    const history = await rpc.handle("channel.history", { id: "bot", conversationKey: "C1" });
    assert.equal(history[0].messages[0].content, "hi");
    assert.ok(svc.requests.some((r) => r.path === "/conversations" && r.query.instanceId === "bot"));
    assert.ok(svc.requests.some((r) => r.path === "/history" && r.query.conversationKey === "C1"));
  } finally {
    await svc.close();
  }
});

test("channel.send posts text to /proactive for the chosen conversation", async () => {
  const svc = await fakeService();
  try {
    const rpc = setup(svc.endpoint);
    const result = await rpc.handle("channel.send", {
      id: "bot", conversationKey: "C1", text: "hello", senderId: "U-1", recvType: "user",
    });
    assert.equal(result.ok, true);
    const post = svc.requests.find((r) => r.path === "/proactive");
    assert.equal(post.body.text, "hello");
    assert.equal(post.body.conversationKey, "C1");
    // senderId is required for QQ private chats (driver uses userOpenId).
    assert.equal(post.body.senderId, "U-1");
    assert.equal(post.body.recvType, "user");
  } finally {
    await svc.close();
  }
});

test("channel.send rejects empty text", async () => {
  const svc = await fakeService();
  try {
    const rpc = setup(svc.endpoint);
    await assert.rejects(rpc.handle("channel.send", { id: "bot", conversationKey: "C1", text: "  " }), /text must not be empty/);
  } finally {
    await svc.close();
  }
});

test("commands fail cleanly when the instance is not connected", async () => {
  const rpc = setup("http://127.0.0.1:1");
  await assert.rejects(rpc.handle("channel.conversations", { id: "ghost" }), /not connected/);
});

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("condition not met in time");
}

test("channel.subscribe refuses a disconnected instance", async () => {
  const svc = await fakeService();
  try {
    const core = { channelServices: new Map([["bot", { endpoint: svc.endpoint, connected: false }]]) };
    const rpc = new RpcRegistry(core, { strict: false });
    defineChannelChatCommands(rpc);
    await assert.rejects(
      rpc.handle("channel.subscribe", { id: "bot" }, { onEvent: () => {}, onCancel: () => {} }),
      /disconnected; connect it first/
    );
  } finally {
    await svc.close();
  }
});

test("channel.subscribe forwards inbound frames and ACKs them without a turn", async () => {
  const svc = await fakeService();
  let cancel = null;
  try {
    const rpc = setup(svc.endpoint);
    const events = [];
    const streaming = rpc.handle("channel.subscribe", { id: "bot" }, {
      onEvent: (event) => events.push(event),
      onCancel: (fn) => { cancel = fn; },
    });
    await waitFor(() => svc.subscribers.length === 1);
    svc.publish({
      type: "message", eventId: "e-1", instanceId: "bot", conversationKey: "C1",
      messages: [{ role: "user", content: "hi" }],
    });
    await waitFor(() => events.length === 1);
    assert.equal(events[0].type, "message");
    assert.equal(events[0].message.eventId, "e-1");
    await waitFor(() => svc.requests.some((r) => r.path === "/proactive" && r.body && r.body.status === "ack"));
    const ack = svc.requests.find((r) => r.path === "/proactive" && r.body && r.body.status === "ack");
    assert.equal(ack.body.ackEventId, "e-1");
    assert.ok(typeof cancel === "function");
    cancel();
    await streaming;
  } finally {
    await svc.close();
  }
});
