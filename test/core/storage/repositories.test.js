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
    const group = await h.store.run("group.start", { session_id: session.id });
    await h.store.run("message.add", { session_id: session.id, group, role: "user", content: "hello" });
    const assistant = await h.store.run("message.add", {
      session_id: session.id, group, role: "assistant", content: "checking",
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
    const tool = await h.store.run("message.add", {
      session_id: session.id, group, role: "tool", content: "file body", tool_call_id: "call-1",
    });
    assert.equal((await h.store.run("session.tail", { session_id: session.id })).tail_message_id, tool.id);

    const surface = await h.store.getSurface({ session_id: session.id });
    assert.equal(surface.nodes.length, 3);
    assert.equal(surface.nodes[1].message.tool_calls[0].id, "call-1");
    assert.equal(surface.nodes[2].message.tool_call_id, "call-1");

    const trajectory = await h.store.getTrajectory({ session_id: session.id });
    assert.equal(trajectory[0].steps[0].calls[0].name, "read_file");
    assert.equal(trajectory[0].steps[0].calls[0].result, "file body");

    await h.store.run("compaction.anchor.add", {
      covers_until_message_id: assistant.id,
      summary: "tail summary",
    });
    const removed = await h.store.run("session.delete", { id: session.id, hard: true });
    assert.equal(removed.id, session.id);
    assert.equal(await h.store.getSession({ id: session.id }), undefined);
    assert.deepEqual(await h.store.listTurns({ session_id: session.id }), []);
    assert.equal(await h.store.getMessage({ id: assistant.id }), undefined);
    assert.deepEqual(await h.store.repos.conversation.listCompactionAnchors(), []);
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

    const group = await h.store.run("group.start", { session_id: session.id });
    await h.store.run("message.add", { session_id: session.id, group, role: "user", content: "old" });
    const covered = await h.store.run("message.add", { session_id: session.id, group, role: "assistant", content: "old reply" });
    await h.store.run("message.add", { session_id: session.id, group, role: "user", content: "new" });
    const written = await h.store.run("compaction.anchor.add", {
      covers_until_message_id: covered.id,
      summary: "summary body",
      trigger: "manual",
    });
    assert.equal(written.covers_until_message_id, covered.id);
    const records = await h.store.run("session.compactions", { session_id: session.id });
    assert.equal(records.length, 1);
    assert.equal(records[0].status, "succeeded");
    assert.equal(records[0].upToMessageId, covered.id);
    const surface = await h.store.run("session.surface", { session_id: session.id });
    assert.equal(surface.nodes[0].kind, "checkpoint");
    assert.equal(surface.nodes.length, 2);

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

test("session.branch reuses the last user and discard hides the old tail", async () => {
  const h = await harness();
  try {
    const ws = await h.store.run("workspace.create", { folder_path: h.dir, folder_name: "branch-test" });
    const parent = await h.store.run("session.create", { workspace_id: ws.id, name: "parent" });
    const group = await h.store.run("group.start", { session_id: parent.id });
    await h.store.run("message.add", { session_id: parent.id, group, role: "user", content: "q1", source: "user" });
    await h.store.run("message.add", { session_id: parent.id, group, role: "assistant", content: "a1" });
    const second = await h.store.run("group.start", { session_id: parent.id });
    await h.store.run("message.add", { session_id: parent.id, group: second, role: "user", content: "q2", source: "user" });
    const oldReply = await h.store.run("message.add", { session_id: parent.id, group: second, role: "assistant", content: "a2" });
    const lastUser = await h.store.run("message.chain", { session_id: parent.id });
    const q2 = lastUser[lastUser.length - 2];

    const discarded = await h.store.run("session.discard", { session_id: parent.id });
    assert.ok(discarded.discarded_at != null);
    const child = await h.store.run("session.branch", {
      session_id: parent.id,
      from_message_id: q2.id,
    });
    assert.notEqual(child.id, parent.id);
    assert.equal(child.tail_message_id, q2.id);
    assert.equal(child.workspace_id, parent.workspace_id);
    const list = await h.store.run("session.list", { workspace_id: ws.id });
    assert.deepEqual(list.map((r) => r.id), [child.id]);
    assert.equal((await h.store.run("session.list", { workspace_id: ws.id, includeDiscarded: true })).length, 2);

    const childGroup = await h.store.run("group.start", { session_id: child.id });
    assert.equal(childGroup.turnSeq, second.turnSeq);
    assert.equal(childGroup.stepSeq, second.stepSeq);
    await h.store.run("message.add", { session_id: child.id, group: childGroup, role: "assistant", content: "a2-alt" });
    assert.deepEqual(
      (await h.store.run("session.surface", { session_id: child.id })).nodes.map((n) => n.message.content),
      ["q1", "a1", "q2", "a2-alt"],
    );
    assert.deepEqual(
      (await h.store.run("session.surface", { session_id: parent.id })).nodes.map((n) => n.message.content),
      ["q1", "a1", "q2", "a2"],
    );
    assert.deepEqual(
      (await h.store.run("message.list", { step_id: second.stepId, session_id: child.id })).map((m) => m.content),
      ["q2", "a2-alt"],
    );
    assert.deepEqual(
      (await h.store.run("message.list", { step_id: second.stepId, session_id: parent.id })).map((m) => m.content),
      ["q2", "a2"],
    );
    await assert.rejects(
      h.store.run("message.add", { session_id: parent.id, group, role: "assistant", content: "late" }),
      /discarded or deleted/,
    );
    assert.ok(oldReply.id > q2.id);
  } finally {
    await cleanup(h);
  }
});
