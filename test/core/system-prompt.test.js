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

test("preloaded skills sit in a stable section and keep literal template braces", () => {
  const out = assemble({
    instructions: "Follow the rules.",
    preloadedSkills: ['<skill_content name="kb-tree-core">\n{{tools}}\n</skill_content>'],
  });
  assert.deepEqual(out.sections.map((section) => section.name), [
    "harness:identity", "base:policy", "agent:instructions", "preloaded:skills", "runtime:context",
  ]);
  assert.match(out.system, /already active/);
  assert.match(out.system, /\{\{tools\}\}/);
});

test("assemble-system preloads skills once and keeps them out of the catalog and skill tool", async () => {
  const { default: assembleSystem } = await import("../../core/loops/nodes/assemble-system/run.js");
  const { run: skillToolRun } = await import("../../tools/skill/skill/run.js");
  const { SkillRegistry } = await import("../../core/skills/registry.js");
  const { setSkillsRegistry } = await import("../../lib/skill-instance/index.js");

  const registry = new SkillRegistry();
  registry.register({ name: "kb-tree-core", description: "Core rules.", content: "Core body." });
  registry.register({ name: "kb-tree-aux", description: "Aux rules.", content: "Aux body." });
  setSkillsRegistry(registry);
  try {
    const emitted = [];
    const services = {
      config: { readSettings: () => ({ identity: "test identity", skills: {} }) },
      store: { run: async () => null },
      skills: registry,
      context: { assembleSystem: assembleSystemPrompt },
      mcp: { resourceServerNames: () => [], serverInstructions: () => [] },
    };
    const ctx = {
      services,
      session: { id: 1, persist: true },
      request: { selected: [] },
      cwd: "/tmp",
      identity: "You are kb-answer.",
      preloadedSkills: ["kb-tree-core", "kb-tree-aux"],
      emit: (event) => emitted.push(event),
    };
    await assembleSystem({}, ctx);
    assert.match(ctx.system, /<skill_content name="kb-tree-core">/);
    assert.match(ctx.system, /Core body\./);
    assert.match(ctx.system, /Aux body\./);
    assert.deepEqual(ctx.preloadedSkills, ["kb-tree-core", "kb-tree-aux"]);
    assert.equal(ctx.catalogMsg, null, "preloaded skills are excluded from the session catalog");
    assert.equal(emitted.length, 1);
    assert.match(
      await skillToolRun({ name: "kb-tree-core" }, { preloadedSkills: ctx.preloadedSkills }),
      /already preloaded/
    );
  } finally {
    setSkillsRegistry(null);
  }
});
