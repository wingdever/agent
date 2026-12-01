import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../../core/storage/store.js";
import { loadMainProfile } from "../../../lib/agent-profile/index.js";
import { createA2ATaskStore } from "../../../lib/a2a-service/task-store.js";
import { A2AProtocolService } from "../../../lib/a2a-service/protocol.js";
import { A2AHttpServer } from "../../../lib/a2a-service/http.js";
import { attach } from "../../../core/a2a/listen.js";
import { resolveA2AProfile } from "../../../core/a2a/profile.js";

test("a2a-listen claims a task, binds context to one session and returns the result", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "a2a-listen-"));
  const workspaceDir = path.join(dir, "workspace");
  await fs.promises.mkdir(workspaceDir);
  const coreStore = await createStore({ path: path.join(dir, "store.db") });
  const taskStore = await createA2ATaskStore({ file: path.join(dir, "a2a.db") });
  const profile = { ...loadMainProfile(), workspace: "" };
  const instance = { id: "demo", agent: profile.id, workspace: workspaceDir, leaseTtlMs: 3_000, requestTimeoutMs: 1_000 };
  const service = new A2AProtocolService({ instance, taskStore, profile, tokenRequired: false });
  const server = new A2AHttpServer({
    service,
    serviceToken: "service-token",
    host: "127.0.0.1",
    port: 0,
    logger: { error() {}, warn() {} },
  });
  await server.start();
  const base = server.address().url;

  const chats = [];
  const fakeAgent = {
    async getOrCreate(sessionId) {
      return {
        sessionId,
        inTurn() { return false; },
        interrupt() { return true; },
      };
    },
    async chat(options) {
      chats.push(options);
      options.onEvent?.({ type: "turn-start" });
      options.onEvent?.({ type: "turn-end", status: "succeeded" });
      return { role: "assistant", content: "A2A answer" };
    },
  };
  const core = {
    store: coreStore,
    agent: fakeAgent,
    interactions: {
      approve() { return true; },
      answerQuestions() { return true; },
      answerPlanReview() { return true; },
    },
  };

  const created = await service.sendMessage({
    message: { messageId: "listen-1", role: "ROLE_USER", parts: [{ kind: "text", text: "hello listener" }] },
    configuration: { returnImmediately: true },
  });
  const taskId = created.task.id;

  const listener = attach(core, {
    endpoint: base,
    instance,
    instanceId: instance.id,
    serviceToken: "service-token",
    profile,
    log: () => {},
  });
  try {
    let task = null;
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      task = taskStore.getTask(taskId);
      if (task && ["COMPLETED", "FAILED", "CANCELED"].includes(task.state)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(task.state, "COMPLETED");
    assert.equal(chats.length, 1);
    assert.equal(chats[0].messages[0].content, "hello listener");
    assert.equal(chats[0].inputSource, "a2a");
    assert.equal(chats[0].autonomy, "autonomous");
    assert.equal(chats[0].profileId, profile.id);

    const context = await coreStore.run("a2aContext.get", { context_id: task.contextId });
    const session = await coreStore.run("session.get", { id: context.sessionId });
    const workspace = await coreStore.run("workspace.get", { id: session.workspace_id });
    const realWorkspace = await fs.promises.realpath(workspaceDir);
    assert.equal(workspace.folder_path, realWorkspace);
    assert.equal(taskStore.getTask(taskId).artifacts.length, 1);
  } finally {
    listener.stop();
    await server.stop();
    taskStore.close();
    await coreStore.close();
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test("a2a profile validation rejects explicit supervised without an interaction channel", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "a2a-profile-"));
  try {
    const profile = { ...loadMainProfile(), workspace: dir, permissions: { autonomy: "supervised", tools: {} } };
    assert.throws(
      () => resolveA2AProfile({ id: "demo", agent: profile.id, workspace: null }, { profile }),
      (error) => error && error.code === "A2A_SUPERVISED_UNSUPPORTED",
    );
    assert.throws(
      () => resolveA2AProfile({ id: "demo", agent: profile.id, workspace: path.join(dir, "missing") }, { profile: loadMainProfile() }),
      (error) => error && error.code === "A2A_WORKSPACE_INVALID",
    );
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});
