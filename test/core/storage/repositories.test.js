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

test("router ops are served by the router repository and settle once", async () => {
  const h = await harness();
  try {
    const now = new Date().toISOString();
    const created = await h.store.run("router.task.create", {
      title: "repo task",
      prompt: "do the work",
      cwd: { path: h.dir, machine: "host" },
      workerId: "codebuddy/test",
      now,
    });
    assert.equal(created.taskId, 1);
    assert.equal(created.assignmentId, 1);

    const first = await h.store.run("router.report.settle", {
      assignmentId: created.assignmentId,
      status: "ready",
      summary: "finished",
      acpSessionId: "acp-1",
      now,
    });
    assert.equal(first.created, true);
    assert.equal(first.report.summary, "finished");

    const replay = await h.store.run("router.report.settle", {
      assignmentId: created.assignmentId,
      status: "failed",
      summary: "should not replace",
      now,
    });
    assert.equal(replay.created, false);
    assert.equal(replay.report.status, "ready");
    assert.equal(replay.report.summary, "finished");

    const rows = await h.store.run("router.task.list");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].taskStatus, "open", "settlement does not close the Task thread");
    assert.equal(rows[0].assignmentStatus, "ended");
    assert.equal(rows[0].reportStatus, "ready");
    assert.deepEqual(rows[0].cwd, { path: h.dir, machine: "host" });
    assert.equal(rows[0].acpSessionId, "acp-1");

    const task = await h.store.run("router.task.get", { taskId: created.taskId });
    assert.equal(task.status, "open");
    assert.equal(task.workerId, "codebuddy/test");
    assert.equal(task.acpSessionId, "acp-1");
    assert.deepEqual(task.cwd, { path: h.dir, machine: "host" });

    const next = await h.store.run("router.assignment.create", {
      taskId: created.taskId,
      workerId: "codebuddy/test",
      now,
    });
    assert.equal(next.assignmentId, 2);
    const settledNext = await h.store.run("router.report.settle", {
      assignmentId: next.assignmentId,
      status: "ready",
      summary: "continued",
      acpSessionId: "acp-2",
      now,
    });
    assert.equal(settledNext.created, true);

    const latest = await h.store.run("router.task.list");
    assert.equal(latest.length, 1, "listTasks shows one row per Task, not per Assignment");
    assert.equal(latest[0].assignmentId, 2);
    assert.equal(latest[0].acpSessionId, "acp-2");
    assert.equal(latest[0].reportStatus, "ready");

    const closed = await h.store.run("router.task.close", { taskId: created.taskId, now });
    assert.equal(closed.status, "ended");
    assert.equal((await h.store.run("router.task.list"))[0].taskStatus, "ended");
    await assert.rejects(
      h.store.run("router.assignment.create", { taskId: created.taskId, workerId: "codebuddy/test", now }),
      /task is closed/,
    );

    const reviewed = await h.store.run("router.report.review", {
      reportId: latest[0].reportId,
      reviewedBy: "human",
      now,
    });
    assert.equal(reviewed.reviewedBy, "human");
    assert.equal((await h.store.run("router.task.list"))[0].reviewedBy, "human");

    await assert.rejects(
      h.store.run("router.report.review", { reportId: 99, now }),
      /report not found/,
    );
  } finally {
    await cleanup(h);
  }
});

test("session.fork derives a frozen child session from a history boundary", async () => {
  const h = await harness();
  try {
    const ws = await h.store.run("workspace.create", { folder_path: h.dir, folder_name: "fork-test" });
    const parent = await h.store.run("session.create", { workspace_id: ws.id, name: "parent" });
    const conv = h.store.repos.conversation;
    const turn1 = await conv.createTurn({ session_id: parent.id, seq: 0, status: "succeeded" });
    const step1 = await conv.createStep({ turn_id: turn1.id, seq: 0, status: "succeeded" });
    await conv.addMessage({ step_id: step1.id, seq: 0, role: "user", content: "q1", session_id: parent.id, source: "user" });
    await conv.addMessage({ step_id: step1.id, seq: 1, role: "assistant", content: "a1", session_id: parent.id });
    const turn2 = await conv.createTurn({ session_id: parent.id, seq: 1, status: "succeeded" });
    const step2 = await conv.createStep({ turn_id: turn2.id, seq: 0, status: "succeeded" });
    await conv.addMessage({ step_id: step2.id, seq: 0, role: "user", content: "q2", session_id: parent.id, source: "user" });
    await conv.addMessage({ step_id: step2.id, seq: 1, role: "assistant", content: "a2", session_id: parent.id });

    const child = await h.store.run("session.fork", { session_id: parent.id, boundary: "before-last-user" });
    assert.notEqual(child.id, parent.id);
    assert.equal(child.workspace_id, parent.workspace_id);
    const fork = await h.store.run("sessionFork.get", { child_session_id: child.id });
    assert.equal(fork.parent_session_id, parent.id);
    assert.equal(fork.parent_boundary_seq, 2);

    const childSurface = await h.store.run("session.surface", { session_id: child.id });
    assert.deepEqual(childSurface.nodes.map((n) => n.message.content), ["q1", "a1"]);

    // Parent keeps its old reply and later changes do not affect the child.
    const turn3 = await conv.createTurn({ session_id: parent.id, seq: 2, status: "succeeded" });
    const step3 = await conv.createStep({ turn_id: turn3.id, seq: 0, status: "succeeded" });
    await conv.addMessage({ step_id: step3.id, seq: 0, role: "user", content: "q3", session_id: parent.id, source: "user" });
    assert.deepEqual(
      (await h.store.run("session.surface", { session_id: parent.id })).nodes.map((n) => n.message.content),
      ["q1", "a1", "q2", "a2", "q3"],
    );
    assert.deepEqual(
      (await h.store.run("session.surface", { session_id: child.id })).nodes.map((n) => n.message.content),
      ["q1", "a1"],
    );
  } finally {
    await cleanup(h);
  }
});
