"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../../core/storage/store.js";

async function harness() {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "storage-repo-"));
  const dbPath = path.join(dir, "store.db");
  const store = await createStore({ path: dbPath });
  return { dir, dbPath, store };
}

async function cleanup(h, store = h.store) {
  await store.close();
  await fs.promises.rm(h.dir, { recursive: true, force: true });
}

test("job ops are served by the jobs repository and keep the legacy row shape", async () => {
  const h = await harness();
  try {
    const workspace = await h.store.run("workspace.create", {
      folder_path: h.dir,
      folder_name: "repo-test",
    });
    const session = await h.store.run("session.create", {
      workspace_id: workspace.id,
      name: "jobs",
    });
    const created = await h.store.run("job.create", {
      job_id: "job-repo-1",
      session_id: session.id,
      kind: "background",
      label: "repo test",
      owner_pid: process.pid,
      boot: "boot-1",
    });
    assert.equal(created.jobId, "job-repo-1");
    assert.equal(created.status, "running");

    const listed = await h.store.run("job.list", { session_id: session.id });
    assert.deepEqual(listed.map((row) => row.jobId), ["job-repo-1"]);
    const running = await h.store.run("job.running");
    assert.equal(running[0].boot, "boot-1");

    const completed = await h.store.run("job.complete", {
      job_id: "job-repo-1",
      status: "completed",
      result: "ok",
    });
    assert.equal(completed.status, "completed");
  } finally {
    await cleanup(h);
  }
});

test("fresh store applies the current schema directly, including profile columns", async () => {
  const h = await harness();
  try {
    const rows = await h.store.db
      .prepare("SELECT profile_id, profile_source, profile_snapshot, profile_hash FROM sessions")
      .all();
    assert.deepEqual(rows, []);
  } finally {
    await cleanup(h);
  }
});

test("conversation ops are served by the conversation repository", async () => {
  const h = await harness();
  try {
    const workspace = await h.store.run("workspace.create", {
      folder_path: h.dir,
      folder_name: "conversation-repo",
    });
    const session = await h.store.run("session.create", {
      workspace_id: workspace.id,
      name: "conversation",
    });
    const turn = await h.store.run("turn.create", { session_id: session.id, seq: 1, status: "running" });
    const step = await h.store.run("step.create", { turn_id: turn.id, seq: 1, status: "running" });

    await h.store.addMessage({ step_id: step.id, seq: 1, role: "user", content: "hello", session_id: session.id });
    const assistant = await h.store.addMessage({
      step_id: step.id,
      seq: 2,
      role: "assistant",
      content: "checking",
      session_id: session.id,
    });
    await h.store.addCall({
      reply_id: assistant.id,
      seq: 1,
      call_id: "call-1",
      name: "read_file",
      arguments: { path: "a.md" },
      status: "running",
      category: "read",
    });
    await h.store.addMessage({
      step_id: step.id,
      seq: 3,
      role: "tool",
      content: "file body",
      session_id: session.id,
    });

    const surface = await h.store.getSurface({ session_id: session.id });
    assert.equal(surface.nodes.length, 3);
    assert.equal(surface.nodes[1].message.tool_calls[0].id, "call-1");
    assert.equal(surface.nodes[2].message.tool_call_id, "call-1");

    const trajectory = await h.store.getTrajectory({ session_id: session.id });
    assert.equal(trajectory[0].steps[0].calls[0].name, "read_file");

    const removed = await h.store.run("session.delete", { id: session.id, hard: true });
    assert.equal(removed.id, session.id);
    assert.equal(await h.store.getSession({ id: session.id }), undefined);
    assert.deepEqual(await h.store.listTurns({ session_id: session.id }), []);
    assert.equal(await h.store.getMessage({ id: assistant.id }), undefined);
  } finally {
    await cleanup(h);
  }
});

test("compaction, context and subagent ops are served by their repositories", async () => {
  const h = await harness();
  try {
    const workspace = await h.store.run("workspace.create", {
      folder_path: h.dir,
      folder_name: "context-repo",
    });
    const session = await h.store.run("session.create", {
      workspace_id: workspace.id,
      name: "context",
    });

    const started = await h.store.run("compaction.start", {
      session_id: session.id,
      trigger: "manual",
      boot: "boot-1",
    });
    assert.equal(started.seq, 1);
    const summary = await h.store.addContent({ content: "summary body" });
    const succeeded = await h.store.run("compaction.succeed", {
      id: started.id,
      summary_content_id: summary.id,
      start_seq: 1,
      end_seq: 2,
      provider: "test",
      model: "test",
    });
    assert.equal(succeeded.status, "succeeded");
    assert.equal(succeeded.summaryContentId, summary.id);
    assert.equal(await h.store.run("compaction.active", { session_id: session.id, boot: "boot-1" }), null);

    await h.store.run("tokenAnchor.save", {
      session_id: session.id,
      header_key: "h1",
      header_tokens: 10,
      input_tokens: 20,
      assistant_tokens: 30,
      usage_total: 60,
    });
    const anchor = await h.store.run("tokenAnchor.get", { session_id: session.id });
    assert.equal(anchor.usageTotal, 60);

    await h.store.run("toolResultPrune.save", {
      message_id: 99,
      content: "pruned",
      chars_before: 100,
      chars_after: 10,
    });

    const sub = await h.store.run("subagent.add", {
      sub_sess_id: 11,
      par_sess_id: session.id,
      agent_name: "worker",
      delivery: "parent",
    });
    assert.equal(sub.agent_name, "worker");
    assert.equal((await h.store.run("subagent.byName", { par_sess_id: session.id, agent_name: "worker" })).sub_sess_id, 11);

    await h.store.run("subagentPrompt.add", { call_id: 1, prompt_id: 2 });
    assert.equal((await h.store.run("subagentPrompt.get", { call_id: 1 })).prompt_id, 2);
    await h.store.run("subagentSettle.add", { output_id: 3, settle_id: 4 });
    assert.equal((await h.store.run("subagentSettle.get", { settle_id: 4 })).output_id, 3);
  } finally {
    await cleanup(h);
  }
});

test("tool and skill registry ops are served by the registry repository", async () => {
  const h = await harness();
  try {
    const tool = await h.store.run("tool.create", {
      name: "demo-tool",
      description: "demo",
      schema_json: "{}",
      path: "tools/demo",
    });
    const skill = await h.store.run("skill.create", {
      name: "demo-skill",
      description: "demo",
      prompt: "body",
      path: "skills/demo",
    });

    await h.store.run("toolSkill.link", { tool_id: tool.id, skill_id: skill.id });
    const linked = await h.store.run("toolSkill.listSkills", { tool_id: tool.id });
    assert.deepEqual(linked.map((row) => row.name), ["demo-skill"]);
    assert.deepEqual(
      (await h.store.run("toolSkill.listTools", { skill_id: skill.id })).map((row) => row.name),
      ["demo-tool"],
    );

    await h.store.run("tool.delete", { id: tool.id });
    assert.deepEqual(await h.store.run("toolSkill.listSkills", { tool_id: tool.id }), []);
    assert.equal((await h.store.run("skill.get", { id: skill.id })).name, "demo-skill");
  } finally {
    await cleanup(h);
  }
});
