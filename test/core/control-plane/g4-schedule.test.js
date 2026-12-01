"use strict";

// G4 scheduling leg: the schedule_* tools run against a real ScheduleService
// and a real store. Schedule is intentionally a tool surface, not an RPC
// command; the G4 chain can still create and read a scheduled task.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../../core/storage/store.js";
import { ScheduleService } from "../../../core/schedule/index.js";
import { loadTools } from "../../../core/tools/registry.js";
import { createToolGrants } from "../../../core/capabilities.js";

test("schedule_create and schedule_list work through the tool grant surface", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "control-schedule-"));
  const store = await createStore({ path: path.join(dir, "store.db") });
  try {
    const ws = await store.run("workspace.create", { folder_path: dir, folder_name: "g4" });
    await store.run("session.create", { workspace_id: ws.id, name: "root", kind: "normal" });
    const service = new ScheduleService({
      store,
      autoTimer: false,
      now: () => new Date("2026-11-29T10:00:00Z"),
      resume: async () => {},
    });
    await service.init();
    const runtime = { schedule: service, sessionId: 1 };
    const grants = createToolGrants({ requires: ["schedule.manage"], services: {}, runtime });
    const tools = await loadTools();

    const created = await tools.get("schedule_create").run({
      title: "G4 check-in",
      prompt: "Check the build and report.",
      target: "this_session",
      timing: { kind: "after", after_seconds: 60 },
    }, { capabilities: grants, sessionId: 1 });
    assert.equal(created.isError, undefined);
    const task = JSON.parse(created.text);
    assert.equal(task.title, "G4 check-in");
    assert.ok(task.id);

    const listed = await tools.get("schedule_list").run({}, { capabilities: grants, sessionId: 1 });
    assert.ok(listed.text.includes("G4 check-in"));
    await service.dispose();
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
