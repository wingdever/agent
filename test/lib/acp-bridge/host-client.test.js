"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import {
  client as createAcpClientApp,
  methods,
  PROTOCOL_VERSION,
} from "@agentclientprotocol/sdk";
import { createAcpServer } from "../../../core/acp/index.js";
import { HostClient, HostClientError } from "../../../lib/acp-bridge/host-client.js";

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function startFakeHost({ token = "svc-secret", cwd = process.cwd() } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || req.url !== "/api/call") {
      res.writeHead(404); return res.end("not found");
    }
    if (req.headers["x-agent-service-token"] !== token) {
      res.writeHead(401, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "unauthorized service token" }));
    }
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      let payload;
      try { payload = JSON.parse(body || "{}"); } catch (_) {
        res.writeHead(400); return res.end("bad json");
      }
      const fn = payload.fn;
      const params = payload.params || {};
      calls.push({ fn, params });
      if (fn === "host.session.create") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({
          sessionId: "1",
          cwd: path.resolve(params.cwd || cwd),
          title: params.title || "fake",
          updatedAt: "2026-11-30 10:00:00",
        }));
      }
      if (fn === "host.session.list") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({
          sessions: [{ sessionId: "1", cwd, title: "fake", updatedAt: "2026-11-30 10:00:00" }],
        }));
      }
      if (fn === "host.session.get") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ sessionId: "1", cwd, title: "fake" }));
      }
      if (fn === "host.chat") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write("data: " + JSON.stringify({ type: "token", delta: "hello" }) + "\n\n");
        res.write("data: " + JSON.stringify({
          type: "tool_call",
          id: "call-1",
          name: "read_file",
          arguments: '{"path":"a.js"}',
        }) + "\n\n");
        res.write("data: " + JSON.stringify({
          type: "tool_result",
          id: "call-1",
          content: "ok",
          isError: false,
        }) + "\n\n");
        res.write("data: " + JSON.stringify({ type: "result", result: { content: "hello" } }) + "\n\n");
        res.write("data: [DONE]\n\n");
        return res.end();
      }
      if (fn === "host.interaction.respond") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ answered: true }));
      }
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "unsupported fn " + fn }));
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  return { server, baseUrl, calls };
}

test("HostClient calls host.* with a service token and reads SSE", async () => {
  const fake = await startFakeHost();
  try {
    const client = new HostClient({ baseUrl: fake.baseUrl, token: "svc-secret" });
    const created = await client.createSession({ cwd: process.cwd(), title: "ACP" });
    assert.equal(created.sessionId, "1");
    assert.equal(created.cwd, process.cwd());

    const updates = [];
    const result = await client.prompt({
      sessionId: "1",
      text: "hi",
      onEvent: (event) => updates.push(event),
    });
    assert.deepEqual(result, { content: "hello" });
    assert.equal(updates[0].type, "token");
    assert.equal(updates[0].delta, "hello");
    assert.equal(updates[1].type, "tool_call");
    assert.equal(fake.calls.some((call) => call.fn === "host.chat"), true);

    const bad = new HostClient({ baseUrl: fake.baseUrl, token: "wrong" });
    await assert.rejects(() => bad.listSessions({}), (error) => {
      assert.ok(error instanceof HostClientError);
      assert.equal(error.status, 401);
      return true;
    });
  } finally {
    await close(fake.server);
  }
});

test("ACP protocol runs over the HTTP HostClient backend", async () => {
  const fake = await startFakeHost({ cwd: process.cwd() });
  try {
    const backend = new HostClient({ baseUrl: fake.baseUrl, token: "svc-secret" });
    const server = createAcpServer({ backend, logger: { warn() {}, error() {} } });
    const clientApp = createAcpClientApp({ name: "acp-bridge-test" });
    const updates = [];
    const clientAppWithUpdates = clientApp.onNotification(methods.client.session.update, ({ params }) => {
      updates.push(params);
    });
    const connection = clientAppWithUpdates.connect(server.app);
    const client = connection.agent;

    await client.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
    const created = await client.request(methods.agent.session.new, {
      cwd: process.cwd(),
      mcpServers: [],
    });
    assert.equal(created.sessionId, "1");

    const result = await client.request(methods.agent.session.prompt, {
      sessionId: created.sessionId,
      prompt: [{ type: "text", text: "hi" }],
    });
    assert.equal(result.stopReason, "end_turn");
    assert.equal(updates.length >= 2, true);
    assert.equal(updates[0].sessionId, "1");
    assert.equal(updates[0].update.sessionUpdate, "agent_message_chunk");
    assert.equal(updates[0].update.content.text, "hello");
    const toolUpdate = updates.find((entry) => entry.update.sessionUpdate === "tool_call");
    assert.equal(toolUpdate.update.toolCallId, "call-1");

    await client.request(methods.agent.session.close, { sessionId: created.sessionId });
    connection.close();
  } finally {
    await close(fake.server);
  }
});
