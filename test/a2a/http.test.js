import test from "node:test";
import assert from "node:assert/strict";
import { createA2ATaskStore } from "../../lib/a2a-service/task-store.js";
import { A2AProtocolService } from "../../lib/a2a-service/protocol.js";
import { A2AHttpServer } from "../../lib/a2a-service/http.js";

function profile() {
  return {
    id: "tester",
    source: "bot",
    permissions: { autonomy: "autonomous", tools: {} },
    meta: { name: "HTTP Tester", description: "", version: "", skills: [] },
    workspace: "",
  };
}

async function harness() {
  const store = await createA2ATaskStore();
  const instance = {
    id: "demo",
    agent: "tester",
    leaseTtlMs: 5_000,
    requestTimeoutMs: 1_000,
    submittedTtlMs: 86_400_000,
  };
  const service = new A2AProtocolService({ instance, taskStore: store, profile: profile(), tokenRequired: true });
  const server = new A2AHttpServer({
    service,
    publicToken: "public-token",
    serviceToken: "service-token",
    host: "127.0.0.1",
    port: 0,
    logger: { error() {}, warn() {} },
  });
  await server.start();
  return { store, service, server, base: server.address().url };
}

async function cleanup(h) {
  await h.server.stop();
  h.store.close();
}

test("public AgentCard is open, JSON-RPC requires bearer, task state is A2A-shaped", async () => {
  const h = await harness();
  try {
    const card = await (await fetch(`${h.base}/a2a/demo/agent-card.json`)).json();
    assert.equal(card.name, "HTTP Tester");
    assert.deepEqual(card.skills, []);
    assert.equal(card.securitySchemes.bearer.scheme, "bearer");

    const noAuth = await fetch(`${h.base}/a2a/demo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "GetTask", params: { taskId: "x" } }),
    });
    assert.equal(noAuth.status, 401);

    const rpc = (body) => fetch(`${h.base}/a2a/demo`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer public-token" },
      body: JSON.stringify(body),
    });
    const send = await rpc({
      jsonrpc: "2.0",
      id: 2,
      method: "SendMessage",
      params: {
        message: { messageId: "http-1", role: "ROLE_USER", parts: [{ kind: "text", text: "over http" }] },
        configuration: { returnImmediately: true },
      },
    });
    const sendBody = await send.json();
    assert.equal(sendBody.result.task.status.state, "TASK_STATE_SUBMITTED");
    const id = sendBody.result.task.id;

    const get = await (await rpc({ jsonrpc: "2.0", id: 3, method: "GetTask", params: { taskId: id } })).json();
    assert.equal(get.result.task.id, id);
  } finally { await cleanup(h); }
});

test("internal endpoints require the service token and claim/result drive the task", async () => {
  const h = await harness();
  try {
    const unauthorized = await fetch(`${h.base}/a2a/demo/tasks/subscribe?since=0`);
    assert.equal(unauthorized.status, 401);

    const health = await (await fetch(`${h.base}/a2a/demo/health`, { headers: { "x-a2a-service-token": "service-token" } })).json();
    assert.equal(health.ok, true);
    assert.equal(health.instanceId, "demo");

    const created = await h.service.sendMessage({
      message: { messageId: "internal-1", role: "ROLE_USER", parts: [{ kind: "text", text: "internal" }] },
      configuration: { returnImmediately: true },
    });
    const taskId = created.task.id;
    const claim = await (await fetch(`${h.base}/a2a/demo/tasks/${taskId}/claim`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-a2a-service-token": "service-token" },
      body: JSON.stringify({ consumerId: "core-test", leaseTtlMs: 5000 }),
    })).json();
    assert.equal(claim.task.state, "WORKING");
    assert.ok(claim.leaseToken);

    const result = await (await fetch(`${h.base}/a2a/demo/tasks/${taskId}/result`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-a2a-service-token": "service-token" },
      body: JSON.stringify({
        leaseToken: claim.leaseToken,
        state: "TASK_STATE_COMPLETED",
        artifacts: [{ parts: [{ text: "done" }] }],
      }),
    })).json();
    assert.equal(result.task.state, "COMPLETED");
    assert.equal(h.store.getTask(taskId).state, "COMPLETED");

    const secondClaim = await fetch(`${h.base}/a2a/demo/tasks/${taskId}/claim`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-a2a-service-token": "service-token" },
      body: JSON.stringify({ consumerId: "core-test" }),
    });
    assert.equal(secondClaim.status, 409);
  } finally { await cleanup(h); }
});

test("SSE replay starts at since and carries submitted events", async () => {
  const h = await harness();
  const controller = new AbortController();
  try {
    await h.service.sendMessage({
      message: { messageId: "sse-1", role: "ROLE_USER", parts: [{ kind: "text", text: "sse" }] },
      configuration: { returnImmediately: true },
    });
    const response = await fetch(`${h.base}/a2a/demo/tasks/subscribe?since=0`, {
      headers: { "x-a2a-service-token": "service-token" },
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    const chunk = await Promise.race([
      reader.read(),
      new Promise((resolve) => setTimeout(() => resolve({ value: null }), 2000)),
    ]);
    const text = chunk.value ? new TextDecoder().decode(chunk.value) : "";
    assert.match(text, /task\.submitted/);
    controller.abort();
    await reader.cancel().catch(() => {});
  } finally {
    controller.abort();
    await cleanup(h);
  }
});
