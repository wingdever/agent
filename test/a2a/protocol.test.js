import test from "node:test";
import assert from "node:assert/strict";
import { createA2ATaskStore } from "../../lib/a2a-service/task-store.js";
import { A2AProtocolService, A2AError, A2A_ERROR } from "../../lib/a2a-service/protocol.js";

function profile(overrides = {}) {
  return {
    id: "tester",
    source: "bot",
    permissions: { autonomy: "autonomous", tools: {} },
    meta: { name: "Tester", description: "test profile", version: "", skills: [] },
    workspace: "",
    ...overrides,
  };
}

function instance(overrides = {}) {
  return {
    id: "demo",
    agent: "tester",
    leaseTtlMs: 5_000,
    requestTimeoutMs: 2_000,
    submittedTtlMs: 86_400_000,
    ...overrides,
  };
}

async function harness() {
  const store = await createA2ATaskStore();
  const service = new A2AProtocolService({
    instance: instance(),
    taskStore: store,
    profile: profile(),
    tokenRequired: true,
  });
  return { store, service };
}

const message = (id, text, extra = {}) => ({
  messageId: id,
  role: "ROLE_USER",
  parts: [{ kind: "text", text }],
  ...extra,
});

test("AgentCard comes from Profile meta and uses empty defaults", async () => {
  const { store, service } = await harness();
  try {
    const card = service.agentCard({ baseUrl: "http://127.0.0.1:8787", tokenRequired: true });
    assert.equal(card.name, "Tester");
    assert.equal(card.description, "test profile");
    assert.equal(card.version, "");
    assert.deepEqual(card.skills, []);
    assert.equal(card.securitySchemes.bearer.scheme, "bearer");
    assert.equal(card.supportedInterfaces[0].protocolVersion, "1.0.1");
  } finally { store.close(); }
});

test("SendMessage creates SUBMITTED Task and messageId is idempotent", async () => {
  const { store, service } = await harness();
  try {
    const first = await service.sendMessage({
      message: message("m-1", "hello"),
      configuration: { returnImmediately: true },
    });
    assert.equal(first.task.status.state, "TASK_STATE_SUBMITTED");
    const second = await service.sendMessage({
      message: message("m-1", "hello again"),
      configuration: { returnImmediately: true },
    });
    assert.equal(second.task.id, first.task.id);
    assert.equal(store.listTasks({}).length, 1);

    const claimed = service.claim({ taskId: first.task.id, owner: "core", ttlMs: 5_000 });
    assert.equal(claimed.task.state, "WORKING");
    assert.ok(claimed.leaseToken);
    const settled = service.result({
      taskId: first.task.id,
      leaseToken: claimed.leaseToken,
      state: "TASK_STATE_COMPLETED",
      artifacts: [{ artifactId: "a", parts: [{ kind: "text", text: "answer" }] }],
    });
    assert.equal(settled.task.state, "COMPLETED");
    assert.equal(store.getTask(first.task.id).state, "COMPLETED");
  } finally { store.close(); }
});

test("one context allows only one active Task", async () => {
  const { store, service } = await harness();
  try {
    await service.sendMessage({
      message: message("m-a", "first", { contextId: "ctx" }),
      configuration: { returnImmediately: true },
    });
    await assert.rejects(
      () => service.sendMessage({
        message: message("m-b", "second", { contextId: "ctx" }),
        configuration: { returnImmediately: true },
      }),
      (error) => error instanceof A2AError && error.code === A2A_ERROR.TASK_ALREADY_ACTIVE,
    );
  } finally { store.close(); }
});

test("CancelTask wins over a late result", async () => {
  const { store, service } = await harness();
  try {
    const created = await service.sendMessage({
      message: message("m-cancel", "slow"),
      configuration: { returnImmediately: true },
    });
    const claimed = service.claim({ taskId: created.task.id, owner: "core" });
    const canceled = service.cancelTask({ taskId: created.task.id });
    assert.equal(canceled.task.status.state, "TASK_STATE_CANCELED");
    const late = service.result({
      taskId: created.task.id,
      leaseToken: claimed.leaseToken,
      state: "COMPLETED",
      artifacts: [{ parts: [{ text: "late" }] }],
    });
    assert.equal(late.ignored, true);
    assert.equal(late.task.state, "CANCELED");
    assert.equal(store.getTask(created.task.id).state, "CANCELED");
  } finally { store.close(); }
});

test("lease expiry fails WORKING and SUBMITTED expiry fails idle tasks", async () => {
  const { store, service } = await harness();
  try {
    const created = await service.sendMessage({
      message: message("m-lease", "lease"),
      configuration: { returnImmediately: true },
    });
    service.claim({ taskId: created.task.id, owner: "core", ttlMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const swept = service.sweep();
    assert.equal(swept.leases, 1);
    assert.equal(store.getTask(created.task.id).state, "FAILED");
    assert.equal(store.getTask(created.task.id).error.code, "CORE_LEASE_EXPIRED");

    const idleStore = await createA2ATaskStore();
    const idleService = new A2AProtocolService({
      instance: instance({ submittedTtlMs: 1 }),
      taskStore: idleStore,
      profile: profile(),
      tokenRequired: true,
    });
    try {
      const idle = await idleService.sendMessage({
        message: message("m-submitted", "idle"),
        configuration: { returnImmediately: true },
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      const idleSwept = idleService.sweep();
      assert.equal(idleSwept.submitted, 1);
      assert.equal(idleStore.getTask(idle.task.id).state, "FAILED");
      assert.equal(idleStore.getTask(idle.task.id).error.code, "SUBMITTED_EXPIRED");
    } finally { idleStore.close(); }
  } finally { store.close(); }
});

test("text-only parts are enforced", async () => {
  const { store, service } = await harness();
  try {
    await assert.rejects(
      () => service.sendMessage({
        message: { messageId: "m-url", role: "ROLE_USER", parts: [{ kind: "url", url: "https://example.com" }] },
        configuration: { returnImmediately: true },
      }),
      (error) => error instanceof A2AError && error.code === A2A_ERROR.INVALID_PARAMS,
    );
  } finally { store.close(); }
});
