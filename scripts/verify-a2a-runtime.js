#!/usr/bin/env node
"use strict";

// Runtime/architecture gate for the independent A2A service:
//   - no createCore() in the service entry point
//   - lib/a2a-service never imports core or calls agent.chat
//   - internal stream/claim/result endpoints exist
//   - a small live smoke covers card → submit → claim → result → get

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startA2AService } from "../lib/a2a-service/runtime.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

const entry = read("a2a-server.js");
assert.match(entry, /services\/a2a-run\/cli\.js/, "a2a-server.js must delegate to services/a2a-run/cli.js");
assert.doesNotMatch(entry, /createCore/, "a2a-server.js must not create a core");

const run = read("services/a2a-run/cli.js");
assert.match(run, /--instance/, "services/a2a-run/cli.js must take --instance");
assert.doesNotMatch(run, /approval-policy|approvalPolicy|--name|--workspace/, "services/a2a-run/cli.js must not own agent policy");

for (const file of fs.readdirSync(path.join(root, "lib", "a2a-service"))) {
  if (!file.endsWith(".js")) continue;
  const text = read(path.join("lib", "a2a-service", file));
  assert.doesNotMatch(text, /from\s+["'].*core\//, `${file} must not import core/`);
  assert.doesNotMatch(text, /agent\.chat\s*\(/, `${file} must not run agent.chat`);
}

const listen = read("core/a2a/listen.js");
assert.match(listen, /tasks\/subscribe/, "core listener must subscribe to task events");
assert.match(listen, /\/claim/, "core listener must claim tasks");
assert.match(listen, /\/result/, "core listener must settle tasks");

const store = read("lib/a2a-service/task-store.js");
assert.match(store, /a2a_tasks/);
assert.match(store, /a2a_messages/);
assert.match(store, /a2a_events/);
assert.doesNotMatch(store, /session_id/, "service task DB must not carry a session_id");

const http = read("lib/a2a-service/http.js");
assert.match(http, /x-a2a-service-token/i);
assert.match(http, /tasks\/subscribe/);
assert.match(http, /agent-card\.json/);

const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "verify-a2a-"));
let service = null;
try {
  const configFile = path.join(dir, "a2a.json");
  await fs.promises.writeFile(configFile, JSON.stringify({ instances: [{ id: "verify", agent: "verify-profile", port: 0 }] }));
  const profile = {
    id: "verify-profile",
    source: "bot",
    workspace: "",
    permissions: { autonomy: "autonomous", tools: {} },
    meta: { name: "Verify", description: "", version: "", skills: [] },
  };
  service = await startA2AService({
    instanceId: "verify",
    configFile,
    taskFile: path.join(dir, "tasks.db"),
    publicToken: "public",
    serviceToken: "service",
    profile,
    log: () => {},
    sweepIntervalMs: 0,
  });
  const base = service.address.baseUrl;
  const card = await (await fetch(`${base}/a2a/verify/agent-card.json`)).json();
  assert.equal(card.name, "Verify");
  assert.deepEqual(card.skills, []);

  const send = await (await fetch(`${base}/a2a/verify`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer public" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "SendMessage",
      params: {
        message: { messageId: "verify-1", role: "ROLE_USER", parts: [{ kind: "text", text: "verify" }] },
        configuration: { returnImmediately: true },
      },
    }),
  })).json();
  const taskId = send.result.task.id;
  assert.equal(send.result.task.status.state, "TASK_STATE_SUBMITTED");

  const claim = await (await fetch(`${base}/a2a/verify/tasks/${taskId}/claim`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-a2a-service-token": "service" },
    body: JSON.stringify({ consumerId: "verify-core" }),
  })).json();
  assert.equal(claim.task.state, "WORKING");

  const result = await (await fetch(`${base}/a2a/verify/tasks/${taskId}/result`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-a2a-service-token": "service" },
    body: JSON.stringify({ leaseToken: claim.leaseToken, state: "TASK_STATE_COMPLETED", artifacts: [] }),
  })).json();
  assert.equal(result.task.state, "COMPLETED");

  const get = await (await fetch(`${base}/a2a/verify`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer public" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "GetTask", params: { taskId } }),
  })).json();
  assert.equal(get.result.task.status.state, "TASK_STATE_COMPLETED");
  process.stdout.write("verify-a2a-runtime: ok\n");
} finally {
  if (service) await service.stop().catch(() => {});
  await fs.promises.rm(dir, { recursive: true, force: true });
}
