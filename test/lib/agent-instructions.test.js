"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseInstructions, renderInstructions, normalizeInstructions } from "../../lib/agent-instructions/index.js";

test("parseInstructions reads preamble and the three optional blocks", () => {
  const parts = parseInstructions("Intro.\n\n## Policy\n\nDo not leak.\n\n## Workflow\n\n1. Read.\n2. Act.\n\n## Output\n\n- Cite sources.");
  assert.equal(parts.preamble, "Intro.");
  assert.equal(parts.policy, "Do not leak.");
  assert.equal(parts.workflow, "1. Read.\n2. Act.");
  assert.equal(parts.output, "- Cite sources.");
});

test("legacy instructions without headings stay in preamble", () => {
  const parts = parseInstructions("You are a bot.\nReply briefly.");
  assert.equal(parts.preamble, "You are a bot.\nReply briefly.");
  assert.equal(parts.policy, "");
  assert.equal(parts.workflow, "");
  assert.equal(parts.output, "");
});

test("a heading inside a fenced block is content, not a section boundary", () => {
  const parts = parseInstructions("## Policy\n\n```\n## Workflow\n```\nKeep this rule.");
  assert.match(parts.policy, /## Workflow/);
  assert.ok(parts.policy.includes("Keep this rule."));
  assert.equal(parts.workflow, "");
});

test("renderInstructions drops empty blocks and canonicalizes spacing", () => {
  const text = renderInstructions({ preamble: "Intro.", policy: "", workflow: "  \n1. Step.\n", output: "Path + count." });
  assert.equal(text, "Intro.\n\n## Workflow\n\n1. Step.\n\n## Output\n\nPath + count.");
});

test("normalizeInstructions keeps legacy text and removes empty headings", () => {
  assert.equal(normalizeInstructions("plain text"), "plain text");
  assert.equal(normalizeInstructions("## Policy\n\n   \n\n## Output\n\nDone."), "## Output\n\nDone.");
});
