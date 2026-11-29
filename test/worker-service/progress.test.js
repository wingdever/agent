"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { projectUpdate } from "../../lib/worker-driver/progress.js";

test("projectUpdate keeps only text, reasoning and tool-call facts", () => {
  assert.deepEqual(
    projectUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "working" } }),
    { kind: "text", text: "working" },
  );
  assert.deepEqual(
    projectUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } }),
    { kind: "reasoning", text: "thinking" },
  );
  assert.deepEqual(
    projectUpdate({ sessionUpdate: "tool_call", toolCallId: "c1", name: "read" }),
    { kind: "tool_call", toolCallId: "c1", name: "read", status: "pending" },
  );
  assert.equal(
    projectUpdate({ sessionUpdate: "tool_call_update", toolCallId: "c1", name: "read", status: "completed" }).status,
    "completed",
  );
  assert.equal(projectUpdate({ sessionUpdate: "session_info_update", _meta: {} }), null);
  assert.equal(projectUpdate(null), null);
});
