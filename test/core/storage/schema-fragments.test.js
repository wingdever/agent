"use strict";

// The DDL is split by domain for parallel work, but the concatenated statement
// order is the database contract. Catch accidental reordering/regression at
// the fragment boundary.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SCHEMA_STATEMENTS } from "../../../core/storage/schema.js";

test("schema fragments keep the expected table order and no duplicates", () => {
  const tables = SCHEMA_STATEMENTS
    .map((statement) => statement.match(/CREATE TABLE IF NOT EXISTS\s+([a-z0-9_]+)/i))
    .filter(Boolean)
    .map((match) => match[1]);
  const expected = [
    "workspaces", "tools", "skills", "tool_skills",
    "sessions", "session_seq_counters", "session_forks", "turns", "steps",
    "contents", "messages", "calls", "compactions", "token_anchors",
    "tool_result_prunes", "user_jobs", "jobs", "job_owners", "team_tasks",
    "schedules", "subagents", "subagent_prompts", "subagent_settles",
    "flows", "flow_runs", "flow_node_runs", "a2a_instances", "a2a_contexts",
    "a2a_tasks", "a2a_messages", "router_tasks", "router_assignments", "router_reports",
    "control_audit",
  ];
  assert.deepEqual(tables, expected);
  assert.equal(new Set(tables).size, tables.length);
});

test("schema fragments have unique index names", () => {
  const indexes = SCHEMA_STATEMENTS
    .map((statement) => statement.match(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS\s+([a-z0-9_]+)/i))
    .filter(Boolean)
    .map((match) => match[1]);
  assert.ok(indexes.length > 0);
  assert.equal(new Set(indexes).size, indexes.length);
});
