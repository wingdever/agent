"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { render, renderDeep, readPath } from "../core/flow/templating.js";
import { validateFlow } from "../core/flow/validate.js";
import { executeFlow } from "../core/flow/execute.js";
import { describeNodeTypes } from "../core/flow/nodes.js";
import { runKbQuery, runKbRetrieve, runKbWriteback, KB_TOOL_DEFS } from "../core/flow/kb-nodes.js";
import { createFlowService } from "../core/flow/index.js";
import {
  KB_SERVICE_CONFIG_FILE, readKbServiceConfig, validateKbServiceConfig, startKbService,
} from "../core/flow/kb-service.js";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function simpleDefinition() {
  return {
    nodes: [
      { id: "s", type: "start", data: {} },
      { id: "a", type: "llm", data: { prompt: "{{q}}" } },
      { id: "e", type: "end", data: {} },
    ],
    edges: [
      { id: "e1", source: "s", sourcePort: "out", target: "a", targetPort: "in" },
      { id: "e2", source: "a", sourcePort: "out", target: "e", targetPort: "in" },
    ],
  };
}

function ctx({ stream, tools = [], runTool, cwd, appendChain } = {}) {
  return {
    cwd,
    resolveTarget: (data) => ({ model: (data && data.model) || "test-model" }),
    stream: stream || (async () => ({ content: "ok" })),
    appendChain: appendChain || (async () => {}),
    tools: new Map(tools),
    runTool: runTool || (async () => ({ text: "", isError: false })),
  };
}

function fixtureKb(keywordHit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flow-kb-"));
  const cli = path.join(dir, "tools/kb-index");
  fs.mkdirSync(cli, { recursive: true });
  fs.mkdirSync(path.join(dir, "index"), { recursive: true });
  fs.writeFileSync(
    path.join(cli, "query.py"),
    `import json\nprint(json.dumps([{"path":"strees/demo","title":"Demo","matched_section":"定义","keyword_hit":${keywordHit === true ? "True" : "False"}}]))\n`,
  );
  fs.writeFileSync(
    path.join(cli, "explore.py"),
    `import json, sys
from pathlib import Path
cmd = sys.argv[1]
if cmd == "roots":
    print(json.dumps([{"path": "strees/demo", "title": "Demo", "keywords": ["演示节点"], "child_count": 0}]))
elif cmd == "children":
    print(json.dumps({"path": sys.argv[2], "title": "Demo", "children": []}))
elif cmd == "read":
    text = Path("strees/demo/demo.md").read_text(encoding="utf-8")
    print(json.dumps({"path": sys.argv[2], "title": "Demo", "content": text, "sections": ["定义"]}))
else:
    raise SystemExit("unknown command")
`,
  );
  fs.writeFileSync(
    path.join(cli, "build_index.py"),
    'from pathlib import Path\nPath("index-built").write_text("yes", encoding="utf-8")\n',
  );
  fs.writeFileSync(
    path.join(dir, "index/trees.json"),
    JSON.stringify({ roots: [{ path: "strees/demo", children: [] }] }),
  );
  fs.mkdirSync(path.join(dir, "strees/demo"), { recursive: true });
  fs.writeFileSync(path.join(dir, "strees/demo/demo.md"), "---\n名称: Demo\n---\n\n## 定义\n\n内容\n");
  return dir;
}

test("templates resolve dotted paths and preserve native values for whole placeholders", () => {
  const input = { q: "hello", keywords: ["a", "b"], items: [{ name: "x" }] };
  assert.equal(render("{{items.0.name}}", input), "x");
  assert.equal(render("{{}}", input), JSON.stringify(input));
  assert.throws(() => render("{{missing.deep}}", input), /not available/);
  assert.deepEqual(renderDeep({ queries: "{{keywords}}", label: "q={{q}}" }, input), {
    queries: ["a", "b"],
    label: "q=hello",
  });
});

test("validation checks ports, start/end counts and reachability", () => {
  assert.equal(validateFlow(simpleDefinition()).ok, true);
  const noStart = simpleDefinition();
  noStart.nodes[0].type = "llm";
  assert.ok(validateFlow(noStart).violations.some((v) => v.includes("start")));

  const badPort = simpleDefinition();
  badPort.edges[0].sourcePort = "true";
  assert.ok(validateFlow(badPort).violations.some((v) => v.includes("sourcePort")));

  const unreachable = simpleDefinition();
  unreachable.nodes.push({ id: "orphan", type: "end", data: {} });
  assert.ok(validateFlow(unreachable).violations.some((v) => v.includes("unreachable")));

  const badStage = simpleDefinition();
  badStage.nodes[1].stage = "unknown";
  assert.ok(validateFlow(badStage).violations.some((v) => v.includes("stage")));
  const goodStage = simpleDefinition();
  goodStage.nodes[1].stage = "retrieve";
  assert.equal(validateFlow(goodStage).definition.nodes[1].stage, "retrieve");
});

test("executor splits a background edge into a silent second stack", async () => {
  const order = [];
  const def = {
    nodes: [
      { id: "s", type: "start", data: {} },
      { id: "c", type: "condition", data: { field: "verdict", op: "eq", value: "hit" } },
      { id: "w", type: "tool", data: { name: "w" } },
      { id: "a", type: "llm", data: { prompt: "{{verdict}}" } },
      { id: "ew", type: "end", data: {} },
      { id: "ea", type: "end", data: {} },
    ],
    edges: [
      { id: "e1", source: "s", sourcePort: "out", target: "c", targetPort: "in" },
      { id: "e2", source: "c", sourcePort: "true", target: "w", targetPort: "in", background: true },
      { id: "e3", source: "c", sourcePort: "true", target: "a", targetPort: "in" },
      { id: "e4", source: "w", sourcePort: "out", target: "ew", targetPort: "in" },
      { id: "e5", source: "a", sourcePort: "out", target: "ea", targetPort: "in" },
    ],
  };
  const events = [];
  const result = await executeFlow({
    definition: validateFlow(def).definition,
    input: { verdict: "hit" },
    onEvent: (event) => events.push(event),
    ctx: ctx({
      stream: async () => { order.push("answer"); return { content: "final answer" }; },
      tools: [["w", { name: "w" }]],
      runTool: async () => { order.push("write"); return { text: "written" }; },
    }),
  });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(order, ["answer"]);
  assert.deepEqual(result.output, { text: "final answer" });
  assert.ok(result.backgroundWork);
  assert.ok(!events.some((event) => event.nodeId === "w" || event.nodeId === "ew"));

  const bg = await result.backgroundWork.execute();
  assert.equal(bg.status, "succeeded");
  assert.deepEqual(order, ["answer", "write"]);
  assert.equal(bg.output.text, "written");
});

test("executor fails on missing end and on repeated identical cyclic input", async () => {
  const noEnd = {
    nodes: [
      { id: "s", type: "start", data: {} },
      { id: "c", type: "condition", data: { field: "x", op: "eq", value: "never" } },
      { id: "e", type: "end", data: {} },
    ],
    edges: [
      { id: "e1", source: "s", sourcePort: "out", target: "c", targetPort: "in" },
      { id: "e2", source: "c", sourcePort: "true", target: "e", targetPort: "in" },
    ],
  };
  const r1 = await executeFlow({ definition: validateFlow(noEnd).definition, input: { x: "no" }, ctx: ctx() });
  assert.equal(r1.status, "failed");
  assert.match(r1.error, /no branch reached an end node/);

  const loop = {
    nodes: [
      { id: "s", type: "start", data: {} },
      { id: "c", type: "condition", data: { field: "x", op: "nonEmpty" } },
      { id: "e", type: "end", data: {} },
    ],
    edges: [
      { id: "e1", source: "s", sourcePort: "out", target: "c", targetPort: "in" },
      { id: "e2", source: "c", sourcePort: "true", target: "c", targetPort: "in" },
      { id: "e3", source: "c", sourcePort: "false", target: "e", targetPort: "in" },
    ],
  };
  const r2 = await executeFlow({ definition: validateFlow(loop).definition, input: { x: "same" }, ctx: ctx() });
  assert.equal(r2.status, "failed");
  assert.match(r2.error, /endless loop/);
});

test("llm node retries structured output and tool node enforces whitelist", async () => {
  let calls = 0;
  const llmDef = {
    nodes: [
      { id: "s", type: "start", data: {} },
      { id: "l", type: "llm", data: { prompt: "{{q}}", schema: { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } }, additionalProperties: false } } },
      { id: "e", type: "end", data: {} },
    ],
    edges: [
      { id: "e1", source: "s", sourcePort: "out", target: "l", targetPort: "in" },
      { id: "e2", source: "l", sourcePort: "out", target: "e", targetPort: "in" },
    ],
  };
  const llmRes = await executeFlow({
    definition: validateFlow(llmDef).definition,
    input: { q: "test" },
    ctx: ctx({ stream: async () => {
      calls += 1;
      return { content: calls === 1 ? "not json" : '{"ok":true}' };
    } }),
  });
  assert.equal(llmRes.status, "succeeded");
  assert.equal(calls, 2);
  assert.deepEqual(llmRes.output, { ok: true });

  const toolDef = {
    nodes: [
      { id: "s", type: "start", data: {} },
      { id: "t", type: "tool", data: { name: "web_search", tools: ["web_search"], args: { queries: "{{keywords}}" } } },
      { id: "e", type: "end", data: {} },
    ],
    edges: [
      { id: "e1", source: "s", sourcePort: "out", target: "t", targetPort: "in" },
      { id: "e2", source: "t", sourcePort: "out", target: "e", targetPort: "in" },
    ],
  };
  let received = null;
  const toolRes = await executeFlow({
    definition: validateFlow(toolDef).definition,
    input: { keywords: ["kb-tree", "关键词"] },
    ctx: ctx({
      tools: [["web_search", { name: "web_search" }]],
      runTool: async (_tool, args) => { received = args; return { text: "ok" }; },
    }),
  });
  assert.equal(toolRes.status, "succeeded");
  assert.deepEqual(received, { queries: ["kb-tree", "关键词"] });
});

test("kb-query parses query.py JSON and reads the top node md", async () => {
  const dir = fixtureKb();
  try {
    const res = await runKbQuery({ q: "什么是 Demo" }, {}, { cwd: dir });
    assert.equal(res.port, "out");
    assert.deepEqual(res.output.keywords, ["什么是", "Demo"]);
    assert.equal(res.output.topPath, "strees/demo");
    assert.equal(res.output.topSection, "定义");
    assert.match(res.output.topContent, /## 定义/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("kb-retrieve runs a tree-aware model/tool loop and finishes with a structured summary", async () => {
  const dir = fixtureKb();
  try {
    const chain = [];
    const scripted = [
      { name: "kb_roots", arguments: "{}" },
      { name: "kb_children", arguments: JSON.stringify({ path: "strees/demo" }) },
      { name: "kb_search", arguments: JSON.stringify({ query: "Demo 定义", top: 3 }) },
      { name: "kb_read", arguments: JSON.stringify({ path: "strees/demo" }) },
      {
        name: "kb_finish",
        arguments: JSON.stringify({
          q: "Demo 是什么", keywords: ["Demo"], pointPaths: ["strees/demo", "../etc/passwd"],
          path: "strees/demo", section: "定义", writeKeywords: ["演示节点"], topPath: "strees/demo",
        }),
      },
    ];
    let round = 0;
    const calls = [];
    const res = await runKbRetrieve({ q: "Demo 是什么" }, {}, ctx({
      cwd: dir,
      appendChain: async (message) => { chain.push(message); },
      stream: async ({ messages, toolDefs }) => {
        calls.push({ messages, toolDefs });
        assert.deepEqual(messages, []);
        assert.deepEqual(toolDefs.map((d) => d.function.name), KB_TOOL_DEFS.map((d) => d.function.name));
        const call = scripted[round++];
        const toolCall = { id: `c${round}`, type: "function", function: call };
        await chain.push({ role: "assistant", content: "", tool_calls: [toolCall] });
        return { content: "", tool_calls: [toolCall] };
      },
    }));
    assert.equal(res.port, "out");
    assert.equal(calls.length, 5);
    assert.equal(res.output.q, "Demo 是什么");
    assert.deepEqual(res.output.keywords, ["Demo"]);
    assert.deepEqual(res.output.pointPaths, ["strees/demo"]);
    assert.equal(res.output.path, "strees/demo");
    assert.equal(res.output.section, "定义");
    assert.equal(res.output.topPath, "strees/demo");
    assert.equal(res.output.topContent, "---\n名称: Demo\n---\n\n## 定义\n\n内容\n");
    assert.equal(res.output.results[0].path, "strees/demo");
    assert.deepEqual(res.output.readPaths, ["strees/demo"]);
    assert.equal(res.output.truncated, false);
    assert.deepEqual(chain.map((m) => m.role), [
      "system", "user",
      "assistant", "tool", "assistant", "tool", "assistant", "tool",
      "assistant", "tool", "assistant", "tool",
    ]);
    assert.equal(chain[10].tool_calls[0].function.name, "kb_finish");
    assert.equal(chain[11].tool_call_id, "c5");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("kb-retrieve converges on limits and turns tool errors into recoverable results", async () => {
  const dir = fixtureKb();
  try {
    const chain = [];
    let round = 0;
    const res = await runKbRetrieve({ q: "Demo 是什么" }, { maxRounds: 3, maxToolCalls: 2 }, ctx({
      cwd: dir,
      appendChain: async (message) => { chain.push(message); },
      stream: async () => ({
        content: "",
        tool_calls: [{
          id: `c${++round}`,
          type: "function",
          function: { name: round === 1 ? "kb_unknown" : "kb_read", arguments: JSON.stringify({ path: "strees/demo" }) },
        }],
      }),
    }));
    assert.equal(res.output.truncated, true);
    assert.match(res.output.retrieveError, /unknown tool/);
    assert.deepEqual(res.output.readPaths, ["strees/demo"]);
    assert.equal(res.output.topPath, null);
    assert.equal(chain.filter((m) => m.role === "tool").length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("kb-writeback handles questions, knowledge, mysteries, meta and path escape", async () => {
  const dir = fixtureKb();
  try {
    const hit = await runKbWriteback({
      q: "Demo 是什么", verdict: "hit", path: "strees/demo", section: "定义",
      writeKeywords: ["演示节点", "Demo 定义"],
    }, {}, { cwd: dir });
    assert.deepEqual(hit.output.wrote, ["strees/demo/questions.jsonl", "strees/demo/keywords.jsonl"]);
    assert.equal(hit.output.indexed, true);
    assert.equal(fs.existsSync(path.join(dir, "index-built")), true);
    assert.equal(fs.readFileSync(path.join(dir, "strees/demo/keywords.jsonl"), "utf8").trim(),
      '{"keywords":["演示节点","Demo 定义"],"section":"定义"}');

    // Repeating the same write is a no-op.
    const again = await runKbWriteback({
      q: "Demo 是什么", verdict: "hit", path: "strees/demo", section: "定义",
      writeKeywords: ["演示节点", "Demo 定义"],
    }, {}, { cwd: dir });
    assert.deepEqual(again.output.wrote, []);

    const meta = await runKbWriteback({ q: "知识库怎么用", verdict: "meta", isMeta: true }, {}, { cwd: dir });
    assert.deepEqual(meta.output.wrote, []);
    assert.equal(meta.output.skipped, "meta");

    const mystery = await runKbWriteback({
      q: "未知问题", verdict: "mystery", path: "strees/demo", context: "检索无果",
    }, {}, { cwd: dir });
    assert.deepEqual(mystery.output.wrote, ["strees/demo/mysteries.jsonl"]);
    assert.equal(mystery.output.indexed, false);

    const knowledge = await runKbWriteback({
      q: "新主题是什么", verdict: "knowledge", path: "strees/demo", section: "定义",
      writeKeywords: ["新主题"],
      sources: [{ name: "官方文档", url: "https://example.com/doc", note: "" }],
      node: { dir: "strees/demo/new-topic", name: "新主题", nameEn: "New Topic", description: "new", description_zh: "新", body: "## 定义\n\n正文" },
    }, {}, { cwd: dir });
    assert.ok(knowledge.output.wrote.includes("strees/demo/new-topic/new-topic.md"));
    assert.ok(knowledge.output.wrote.includes("strees/demo/new-topic/references.csv"));
    assert.match(fs.readFileSync(path.join(dir, "strees/demo/new-topic/new-topic.md"), "utf8"), /^---\n/);

    await assert.rejects(
      () => runKbWriteback({ q: "x", verdict: "hit", path: "../../etc", section: "定义" }, {}, { cwd: dir }),
      /invalid relative path|escapes workdir/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("kb-writeback backfills keywords only when non-keyword files matched", async () => {
  const dir = fixtureKb(true);
  try {
    const fromKeywordFile = await runKbWriteback({
      q: "Demo 是什么", verdict: "hit", path: "strees/demo", section: "定义",
      keywords: ["Demo"], writeKeywords: ["演示节点"],
      results: [{ path: "strees/demo", keyword_hit: true }],
    }, {}, { cwd: dir });
    assert.deepEqual(fromKeywordFile.output.wrote, ["strees/demo/questions.jsonl"]);
    assert.equal(fs.existsSync(path.join(dir, "strees/demo/keywords.jsonl")), false);

    const fromBody = await runKbWriteback({
      q: "Demo 的定义", verdict: "hit", path: "strees/demo", section: "定义",
      keywords: ["Demo", "定义"], writeKeywords: ["演示节点"],
      results: [{ path: "strees/demo", keyword_hit: false }],
    }, {}, { cwd: dir });
    assert.deepEqual(fromBody.output.wrote, ["strees/demo/questions.jsonl", "strees/demo/keywords.jsonl"]);
    assert.equal(fs.readFileSync(path.join(dir, "strees/demo/keywords.jsonl"), "utf8").trim(),
      '{"keywords":["Demo","定义","演示节点"],"section":"定义"}');

    // A second non-keyword hit for the same section merges into the same line.
    const more = await runKbWriteback({
      q: "Demo 的定义", verdict: "hit", path: "strees/demo", section: "定义",
      keywords: ["演示节点", "示例"], writeKeywords: ["Demo"],
      results: [{ path: "strees/demo", keyword_hit: false }],
    }, {}, { cwd: dir });
    assert.deepEqual(more.output.wrote, ["strees/demo/keywords.jsonl"]);
    assert.equal(fs.readFileSync(path.join(dir, "strees/demo/keywords.jsonl"), "utf8").trim(),
      '{"keywords":["Demo","定义","演示节点","示例"],"section":"定义"}');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("kb-answer graph definition validates and both kb node types are registered", () => {
  const types = describeNodeTypes();
  assert.ok(types["kb-retrieve"] && types["kb-query"] && types["kb-writeback"]);
  const asset = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "assets/flows/kb-answer.json"), "utf8"));
  const checked = validateFlow(asset.definition);
  assert.deepEqual(checked.violations, []);
  assert.equal(checked.definition.workdir, "../kb-tree");
});

test("kb-answer graph runs the hit branch end-to-end with a mocked model", async () => {
  const dir = fixtureKb();
  try {
    const asset = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "assets/flows/kb-answer.json"), "utf8"));
    const store = mockFlowStore();
    const scripted = [
      { name: "kb_roots", arguments: "{}" },
      { name: "kb_search", arguments: JSON.stringify({ query: "Demo 定义", top: 3 }) },
      { name: "kb_read", arguments: JSON.stringify({ path: "strees/demo" }) },
      {
        name: "kb_finish",
        arguments: JSON.stringify({
          q: "Demo 是什么", keywords: ["Demo", "定义"], pointPaths: ["strees/demo"],
          path: "strees/demo", section: "定义", writeKeywords: ["演示节点"], topPath: "strees/demo",
        }),
      },
    ];
    const answer = {
      answer: "Demo 是演示节点。",
      followUps: ["还能问什么"],
      usedPoints: ["strees/demo"],
    };
    let retrieveRound = 0;
    let calls = 0;
    const service = createFlowService({
      store,
      config: { resolveTarget: () => ({ model: "test" }) },
      model: {
        stream: async ({ messages, toolDefs }) => {
          calls += 1;
          if (toolDefs && toolDefs.length) {
            const call = scripted[retrieveRound++];
            return { content: "", tool_calls: [{ id: `r${retrieveRound}`, type: "function", function: call }] };
          }
          const systems = messages.filter((m) => m.role === "system");
          const nodeSystem = systems[systems.length - 2].content;
          if (nodeSystem.includes("命中判定器")) {
            return {
              content: JSON.stringify({
                verdict: "hit", q: "Demo 是什么", keywords: ["Demo", "定义"],
                path: "strees/demo", section: "定义", pointPaths: ["strees/demo"],
                writeKeywords: ["演示节点"],
              }),
            };
          }
          if (nodeSystem.includes("回答器")) return { content: JSON.stringify(answer) };
          throw new Error("unexpected model call");
        },
      },
    });
    const definition = { ...asset.definition, workdir: path.relative(PROJECT_ROOT, dir) };
    const saved = await service.save({ name: "kb-answer", definition });
    assert.equal(saved.ok, true, saved.violations && saved.violations.join("; "));
    const result = await service.run({ flowId: saved.flow.id, input: { q: "Demo 是什么" } });
    assert.equal(result.status, "succeeded", result.error);
    assert.deepEqual(result.output, answer);
    assert.equal(calls, 6);

    const { nodeRuns, runs, messages } = store.state;
    const judgeInput = JSON.parse(nodeRuns.find((n) => n.node_id === "judge_1").input);
    assert.match(judgeInput.topContent, /## 定义/);
    const answerInput = JSON.parse(nodeRuns.find((n) => n.node_id === "answer_1").input);
    assert.deepEqual(answerInput.pointPaths, ["strees/demo"]);
    assert.equal(answerInput.topContent, undefined);
    assert.equal(messages.filter((m) => m.role === "tool").length, 4);
    assert.ok(messages.some((m) => String(m.content).includes("flow_tool_calls")));

    assert.equal(fs.existsSync(path.join(dir, "index-built")), false);
    let bgRow = null;
    for (let i = 0; i < 100; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      bgRow = [...runs.values()].find((r) => r.id !== result.runId && r.status !== "running");
      if (bgRow) break;
    }
    assert.ok(bgRow, "background run did not settle");
    assert.equal(bgRow.status, "succeeded", bgRow.error);
    assert.equal(fs.existsSync(path.join(dir, "index-built")), true, bgRow.output);
    assert.equal(
      fs.readFileSync(path.join(dir, "strees/demo/questions.jsonl"), "utf8").trim(),
      '{"q":"Demo 是什么","section":"定义"}',
    );
    assert.equal(
      fs.readFileSync(path.join(dir, "strees/demo/keywords.jsonl"), "utf8").trim(),
      '{"keywords":["Demo","定义","演示节点"],"section":"定义"}',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function mockFlowStore() {
  const flows = new Map();
  const runs = new Map();
  const nodeRuns = [];
  const workspaces = [];
  const sessions = [];
  const messages = [];
  let flowSeq = 1;
  let runSeq = 1;
  let wsSeq = 1;
  let sessionSeq = 1;
  let messageSeq = 1;
  return {
    state: { flows, runs, nodeRuns, workspaces, sessions, messages },
    run: async (op, params) => {
      if (op === "flow.create") {
        const row = { id: flowSeq++, ...params };
        flows.set(row.id, row);
        return row;
      }
      if (op === "flow.get") return flows.get(Number(params.id)) || null;
      if (op === "flow.list") return [...flows.values()];
      if (op === "workspace.list") return workspaces;
      if (op === "workspace.create") {
        const row = { id: wsSeq++, ...params };
        workspaces.push(row);
        return row;
      }
      if (op === "session.create") {
        const row = { id: sessionSeq++, tail_message_id: null, ...params };
        sessions.push(row);
        return row;
      }
      if (op === "message.chain") {
        const session = sessions.find((s) => s.id === Number(params.session_id));
        const chain = [];
        let cursor = session && session.tail_message_id;
        const seen = new Set();
        while (cursor != null && !seen.has(cursor)) {
          seen.add(cursor);
          const message = messages.find((m) => m.id === cursor);
          if (!message) break;
          chain.push(message);
          cursor = message.prev_message_id;
        }
        return chain.reverse();
      }
      if (op === "message.add") {
        const session = sessions.find((s) => s.id === Number(params.session_id));
        const row = {
          id: messageSeq++,
          prev_message_id: session.tail_message_id,
          role: params.role,
          content: params.content,
          tool_call_id: params.tool_call_id,
          source: params.source,
        };
        messages.push(row);
        session.tail_message_id = row.id;
        return row;
      }
      if (op === "flowRun.create") {
        const row = { id: runSeq++, ...params, status: "running" };
        runs.set(row.id, row);
        return row;
      }
      if (op === "flowNodeRun.add") { nodeRuns.push(params); return null; }
      if (op === "flowNodeRun.list") return nodeRuns.filter((r) => Number(r.run_id) === Number(params.run_id));
      if (op === "flowRun.get") return runs.get(Number(params.id)) || null;
      if (op === "flowRun.finish") {
        const row = runs.get(Number(params.id));
        Object.assign(row, params);
        return row;
      }
      throw new Error("unexpected op " + op);
    },
  };
}

test("flow service records background branches as separate silent runs", async () => {
  const store = mockFlowStore();
  const { runs, nodeRuns, sessions, messages } = store.state;
  const def = {
    nodes: [
      { id: "s", type: "start", data: {} },
      { id: "c", type: "condition", data: { field: "verdict", op: "eq", value: "hit" } },
      { id: "w", type: "tool", data: { name: "w" } },
      { id: "a", type: "llm", data: { prompt: "answer" } },
      { id: "ew", type: "end", data: {} },
      { id: "ea", type: "end", data: {} },
    ],
    edges: [
      { id: "e1", source: "s", sourcePort: "out", target: "c", targetPort: "in" },
      { id: "e2", source: "c", sourcePort: "true", target: "w", targetPort: "in", background: true },
      { id: "e3", source: "c", sourcePort: "true", target: "a", targetPort: "in" },
      { id: "e4", source: "w", sourcePort: "out", target: "ew", targetPort: "in" },
      { id: "e5", source: "a", sourcePort: "out", target: "ea", targetPort: "in" },
    ],
  };
  const service = createFlowService({
    store,
    config: { resolveTarget: () => ({ model: "test" }) },
    model: { stream: async () => ({ content: "answer text" }) },
    tools: new Map([["w", { name: "w" }]]),
    runTool: async () => ({ text: "written" }),
  });
  const saved = await service.save({ name: "bg", definition: def });
  const events = [];
  const result = await service.run({ flowId: saved.flow.id, input: { verdict: "hit" }, onEvent: (e) => events.push(e) });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.output, { text: "answer text" });
  assert.ok(!events.some((e) => e.nodeId === "w" || e.nodeId === "ew"));
  assert.equal(events.filter((e) => e.type === "flow-run-end").length, 1);
  // The background run row and its execution settle asynchronously.
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    const settled = [...runs.values()].some((r) => r.id !== result.runId && r.status !== "running");
    if (settled) break;
  }
  assert.equal(runs.size, 2);
  const bgRow = [...runs.values()].find((r) => r.id !== result.runId);
  assert.equal(bgRow.status, "succeeded");
  assert.equal(bgRow.input, JSON.stringify({ verdict: "hit" }));
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].kind, "flow");
  assert.equal(runs.get(result.runId).session_id, sessions[0].id);
  assert.equal(bgRow.session_id, sessions[0].id);
  assert.deepEqual(messages.map((m) => m.role), ["user", "assistant"]);
  assert.deepEqual(nodeRuns.filter((r) => r.run_id === bgRow.id).map((r) => r.node_id), ["w", "ew"]);
});

test("llm nodes share a growing message-chain prefix and background llm stays out of it", async () => {
  const store = mockFlowStore();
  const { runs, messages } = store.state;
  const def = {
    nodes: [
      { id: "s", type: "start", data: {} },
      { id: "l1", type: "llm", data: { system: "first system", prompt: "first prompt" } },
      { id: "l2", type: "llm", data: { system: "second system", prompt: "second prompt" } },
      { id: "bg", type: "llm", data: { prompt: "silent" } },
      { id: "e", type: "end", data: {} },
      { id: "ebg", type: "end", data: {} },
    ],
    edges: [
      { id: "e1", source: "s", sourcePort: "out", target: "l1", targetPort: "in" },
      { id: "e2", source: "l1", sourcePort: "out", target: "l2", targetPort: "in" },
      { id: "e3", source: "l2", sourcePort: "out", target: "e", targetPort: "in" },
      { id: "e4", source: "l2", sourcePort: "out", target: "bg", targetPort: "in", background: true },
      { id: "e5", source: "bg", sourcePort: "out", target: "ebg", targetPort: "in" },
    ],
  };
  const calls = [];
  const service = createFlowService({
    store,
    config: { resolveTarget: () => ({ model: "test" }) },
    model: {
      stream: async ({ messages: sent }) => {
        calls.push(sent);
        return { content: "reply-" + calls.length };
      },
    },
  });
  const saved = await service.save({ name: "chain", definition: def });
  const result = await service.run({ flowId: saved.flow.id, input: { q: "hello" } });
  assert.equal(result.status, "succeeded");
  assert.ok(calls.length >= 2);
  assert.deepEqual(calls[0], [{ role: "system", content: "first system" }, { role: "user", content: "first prompt" }]);
  assert.deepEqual(calls[1].slice(0, calls[0].length + 1), [
    ...calls[0],
    { role: "assistant", content: "reply-1" },
  ]);
  assert.deepEqual(calls[1].slice(calls[0].length + 1), [
    { role: "system", content: "second system" },
    { role: "user", content: "second prompt" },
  ]);
  assert.deepEqual(messages.map((m) => m.role), ["system", "user", "assistant", "system", "user", "assistant"]);
  assert.equal(messages[2].prev_message_id, messages[1].id);
  assert.equal(messages[5].prev_message_id, messages[4].id);

  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    if ([...runs.values()].some((r) => r.id !== result.runId && r.status !== "running")) break;
  }
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], [{ role: "user", content: "silent" }]);
  assert.equal(messages.length, 6);
});

test("flow service validates before saving and persists the definition", async () => {
  const rows = new Map();
  let seq = 1;
  const store = {
    run: async (op, params) => {
      if (op === "flow.create") {
        const row = { id: seq++, ...params };
        rows.set(row.id, row);
        return row;
      }
      throw new Error("unexpected op " + op);
    },
  };
  const service = createFlowService({ store });
  const bad = await service.save({ name: "bad", definition: { nodes: [], edges: [] } });
  assert.equal(bad.ok, false);
  assert.ok(bad.violations.length > 0);
  assert.equal(rows.size, 0);

  const saved = await service.save({ name: "unit", definition: simpleDefinition() });
  assert.equal(saved.ok, true);
  assert.equal(saved.flow.name, "unit");
  assert.deepEqual(JSON.parse(saved.flow.definition), validateFlow(simpleDefinition()).definition);
});

function kbAnswerDefinition() {
  const def = simpleDefinition();
  def.nodes[1].data = {
    prompt: "{{q}}",
    schema: {
      type: "object",
      properties: {
        answer: { type: "string" },
        followUps: { type: "array", items: { type: "string" } },
        usedPoints: { type: "array", items: { type: "string" } },
      },
      required: ["answer", "followUps", "usedPoints"],
    },
  };
  return def;
}

async function createTestKbService({ config, model }) {
  const store = mockFlowStore();
  const flow = createFlowService({
    store,
    config: { resolveTarget: () => ({ model: "test" }) },
    model,
  });
  const saved = await flow.save({ name: "kb-answer", definition: kbAnswerDefinition() });
  assert.equal(saved.ok, true);
  const core = { flow };
  const server = await startKbService({ core, config });
  return { core, server, state: store.state };
}

function kbServiceConfig(overrides = {}) {
  return {
    enabled: true,
    host: "127.0.0.1",
    port: 0,
    queueLimit: 4,
    queueWaitMs: 2000,
    requestTimeoutMs: 5000,
    ...overrides,
  };
}

function postKbAnswer(port, payload) {
  return fetch("http://127.0.0.1:" + port + "/v1/kb-answer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

test("kb-service config is explicit and validated", () => {
  const valid = {
    enabled: true, host: "127.0.0.1", port: 18767,
    queueLimit: 8, queueWaitMs: 30000, requestTimeoutMs: 120000,
  };
  assert.deepEqual(validateKbServiceConfig(valid), valid);
  for (const key of Object.keys(valid)) {
    const bad = { ...valid };
    delete bad[key];
    assert.throws(() => validateKbServiceConfig(bad), new RegExp(`missing config field "${key}"`));
  }
  assert.throws(() => validateKbServiceConfig({ ...valid, port: -1 }), /port/);
  assert.throws(() => validateKbServiceConfig({ ...valid, enabled: "true" }), /enabled/);
  assert.throws(() => validateKbServiceConfig({ ...valid, requestTimeoutMs: 0 }), /requestTimeoutMs/);

  const file = path.join(os.tmpdir(), `kb-service-test-${process.pid}.json`);
  fs.writeFileSync(file, JSON.stringify(valid));
  try {
    assert.deepEqual(readKbServiceConfig(file), valid);
  } finally {
    fs.rmSync(file, { force: true });
  }
  assert.doesNotThrow(() => readKbServiceConfig(KB_SERVICE_CONFIG_FILE));
});

test("kb-service serves the browser page and healthz, and serializes kb-answer requests", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let calls = 0;
  const { server } = await createTestKbService({
    config: kbServiceConfig(),
    model: {
      stream: async () => {
        calls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 30));
        inFlight -= 1;
        return {
          content: JSON.stringify({
            answer: "answer-" + calls,
            followUps: ["next?"],
            usedPoints: ["demo"],
          }),
        };
      },
    },
  });
  try {
    const base = "http://127.0.0.1:" + server.port;
    const page = await fetch(base + "/");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type"), /text\/html/);
    const html = await page.text();
    assert.ok(html.includes('"/v1/kb-answer"'));
    assert.ok(html.includes("/v1/kb-answer/runs/"));
    assert.ok(html.includes("usedPoints"));
    assert.equal((await fetch(base + "/index.html")).status, 200);
    const health = await fetch(base + "/healthz");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    assert.equal((await fetch(base + "/nope")).status, 404);
    assert.equal((await postKbAnswer(server.port, { q: "" })).status, 400);
    assert.equal((await postKbAnswer(server.port, { q: 123 })).status, 400);

    const [r1, r2] = await Promise.all([
      postKbAnswer(server.port, { q: "one" }),
      postKbAnswer(server.port, { q: "two" }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    const b1 = await r1.json();
    const b2 = await r2.json();
    assert.equal(b1.answer, "answer-1");
    assert.equal(b2.answer, "answer-2");
    assert.deepEqual(b1.followUps, ["next?"]);
    assert.deepEqual(b1.usedPoints, ["demo"]);
    assert.equal(typeof b1.runId, "number");
    assert.notEqual(b1.runId, b2.runId);
    assert.equal(maxInFlight, 1);
  } finally {
    await server.close();
  }
});

test("kb-service enforces queue limit and queue wait timeout", async () => {
  const { server } = await createTestKbService({
    config: kbServiceConfig({ queueLimit: 1, queueWaitMs: 40 }),
    model: {
      stream: async () => {
        await new Promise((resolve) => setTimeout(resolve, 180));
        return { content: JSON.stringify({ answer: "ok", followUps: [], usedPoints: [] }) };
      },
    },
  });
  try {
    const [r1, r2, r3] = await Promise.all([
      postKbAnswer(server.port, { q: "one" }),
      postKbAnswer(server.port, { q: "two" }),
      postKbAnswer(server.port, { q: "three" }),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 429);
    assert.equal(r3.status, 429);
    const errors = [(await r2.json()).error, (await r3.json()).error];
    assert.ok(errors.includes("queue is full"));
    assert.ok(errors.includes("queue wait timed out"));
  } finally {
    await server.close();
  }
});

test("kb-service cancels a timed-out request and holds the serial slot until it settles", async () => {
  const cancelled = [];
  let firstSettled = false;
  let secondSeenFirst = null;
  let calls = 0;
  const { core, server } = await createTestKbService({
    config: kbServiceConfig({ queueWaitMs: 5000, requestTimeoutMs: 50 }),
    model: {
      stream: async () => {
        calls += 1;
        if (calls === 1) {
          await new Promise((resolve) => setTimeout(resolve, 160));
          firstSettled = true;
        } else {
          secondSeenFirst = firstSettled;
        }
        return { content: JSON.stringify({ answer: "ok", followUps: [], usedPoints: [] }) };
      },
    },
  });
  const originalCancel = core.flow.cancel;
  core.flow.cancel = (id) => {
    cancelled.push(id);
    return originalCancel(id);
  };
  try {
    const timedOut = await postKbAnswer(server.port, { q: "slow" });
    assert.equal(timedOut.status, 504);
    assert.equal(cancelled.length, 1);
    assert.equal(typeof cancelled[0], "number");
    const next = await postKbAnswer(server.port, { q: "after" });
    assert.equal(next.status, 200);
    assert.equal(secondSeenFirst, true);
  } finally {
    await server.close();
  }
});

test("kb-service traces node runs only for runs of its own kb-answer flow", async () => {
  const { server, state } = await createTestKbService({
    config: kbServiceConfig(),
    model: {
      stream: async () => ({
        content: JSON.stringify({ answer: "ok", followUps: ["more?"], usedPoints: ["demo"] }),
      }),
    },
  });
  try {
    const base = "http://127.0.0.1:" + server.port;
    const answer = await (await postKbAnswer(server.port, { q: "hello" })).json();
    const trace = await fetch(base + "/v1/kb-answer/runs/" + answer.runId);
    assert.equal(trace.status, 200);
    const data = await trace.json();
    assert.equal(data.runId, answer.runId);
    assert.equal(data.status, "succeeded");
    assert.deepEqual(data.nodes.map((n) => n.nodeId), ["s", "a", "e"]);
    assert.equal(data.nodes[1].nodeType, "llm");
    assert.equal(data.nodes[1].output.answer, "ok");
    assert.equal((await fetch(base + "/v1/kb-answer/runs/9999")).status, 404);
    assert.equal((await fetch(base + "/v1/kb-answer/runs/abc")).status, 404);
    state.runs.set(9999, { id: 9999, flow_id: 999, status: "succeeded" });
    assert.equal((await fetch(base + "/v1/kb-answer/runs/9999")).status, 404);
  } finally {
    await server.close();
  }
});
