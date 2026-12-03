"use strict";

// Prompt layers: identity, global baseline, persona, agent instructions, instance
// overlay. The order is intentional and must stay stable across call sites.

import { test } from "node:test";
import assert from "node:assert/strict";
import { BASE_POLICY, SECTION_ORDERS, assembleSystemPrompt } from "../../core/context/system-prompt.js";

function assemble(extra = {}) {
  return assembleSystemPrompt({
    identity: "test identity",
    tools: [],
    cwd: "/tmp",
    model: "test-model",
    ...extra,
  });
}

test("the global baseline is always present and ranked before role instructions", () => {
  const out = assemble();
  assert.match(out.system, /## Operating baseline/);
  assert.ok(out.sections.some((section) => section.name === "base:policy"));
  assert.equal(SECTION_ORDERS.BASE_POLICY, -500);
  assert.ok(SECTION_ORDERS.BASE_POLICY < SECTION_ORDERS.DEPLOYMENT_PERSONA);
});

test("identity, persona and instructions are separate sections", () => {
  const out = assemble({
    persona: "Be brief.",
    instructions: "Always cite the source.",
    instancePolicy: "This group speaks Chinese.",
  });
  assert.deepEqual(out.sections.map((section) => section.name), [
    "harness:identity",
    "base:policy",
    "deployment:persona",
    "agent:instructions",
    "instance:instructions",
    "runtime:context",
  ]);
  assert.match(out.system, /Be brief\./);
  assert.match(out.system, /Always cite the source\./);
  assert.match(out.system, /This group speaks Chinese\./);
});

test("instructions subblocks stay inside one section and empty blocks disappear", () => {
  const out = assemble({
    instructions: "Intro.\n\n## Policy\n\nDo not leak.\n\n## Workflow\n\n   \n\n## Output\n\nCite sources.",
  });
  const section = out.sections.find((item) => item.name === "agent:instructions");
  assert.ok(section);
  assert.match(section.text, /^Intro\./);
  assert.match(section.text, /## Policy\n\nDo not leak\./);
  assert.doesNotMatch(section.text, /## Workflow/);
  assert.match(section.text, /## Output\n\nCite sources\./);
});

test("empty optional layers disappear without leaving blank sections", () => {
  const out = assemble({ persona: "", instructions: "   ", instancePolicy: "" });
  const names = out.sections.map((section) => section.name);
  assert.ok(!names.includes("deployment:persona"));
  assert.ok(!names.includes("agent:instructions"));
  assert.ok(!names.includes("instance:instructions"));
});

test("a deployment can replace the baseline text but not accidentally add it twice", () => {
  const out = assemble({ basePolicy: "Custom baseline." });
  assert.match(out.system, /Custom baseline\./);
  assert.doesNotMatch(out.system, new RegExp(BASE_POLICY.split("\n")[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(out.sections.filter((section) => section.name === "base:policy").length, 1);
});
