"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openAcpSession } from "../../lib/worker-service/acp-session.js";

const FIXTURE = fileURLToPath(new URL("../fixtures/fake-acp-worker.js", import.meta.url));
// Prefer the stable Node install when present; process.execPath may point at
// an fnm launcher path in this runtime.
const NODE = fs.existsSync("/opt/nodejs/22/bin/node") ? "/opt/nodejs/22/bin/node" : process.execPath;
const worker = { command: NODE, args: [FIXTURE] };
const logger = { info: () => {}, warn: () => {} };

function open(extra = {}) {
  return openAcpSession({
    worker,
    cwd: path.dirname(FIXTURE),
    logger,
    timeoutMs: 5000,
    ...extra,
  });
}

test("openAcpSession keeps one child and one session across prompts", async () => {
  const session = await open();
  try {
    assert.equal(session.sessionId, "fake-session-1");
    assert.equal(session.resumed, false);
    const first = await session.prompt("first");
    const second = await session.prompt("second");
    assert.equal(first.finalText, "turn 1: first");
    assert.equal(second.finalText, "turn 2: second");
    assert.equal(first.acpSessionId, session.sessionId);
    assert.equal(second.acpSessionId, session.sessionId);
    assert.equal(session.isHealthy(), true);
  } finally {
    await session.close();
  }
});

test("openAcpSession marks a failed prompt unhealthy and refuses reuse", async () => {
  const session = await open();
  try {
    await assert.rejects(session.prompt("__fail__"), /fake prompt failure/);
    assert.equal(session.isHealthy(), false);
    await assert.rejects(session.prompt("after failure"), /ACP session is unhealthy/);
  } finally {
    await session.close();
  }
});

test("openAcpSession resumes a persisted session when the agent supports it", async () => {
  const session = await open({ resumeSessionId: "fake-resumed" });
  try {
    assert.equal(session.sessionId, "fake-resumed");
    assert.equal(session.resumed, true);
    const answer = await session.prompt("after resume");
    assert.equal(answer.finalText, "turn 1: after resume");
    assert.equal(answer.acpSessionId, "fake-resumed");
  } finally {
    await session.close();
  }
});
