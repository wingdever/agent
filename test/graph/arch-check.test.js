"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateRules } from "../../scripts/graph/arch-check.js";

const layers = { mapping: [{ layer: "core", prefix: "core/" }] };
const nodes = [
  "core/a/index.js",
  "core/a/x.js",
  "core/a/y.js",
  "core/b/index.js",
  "core/b/internal.js",
  "core/root.js",
  "core/index.js",
  "core/agent.js",
  "core/subagent-runtime.js",
].map((id) => ({ id }));

function run(edges, allow = []) {
  return evaluateRules(
    { nodes, edges },
    { layers, rules: [], coreDomains: { severity: "error", entry: "index.js", allow } },
  );
}

function runWith(edges, extra) {
  return evaluateRules({ nodes, edges }, { layers, rules: [], ...extra });
}

test("same-domain and public-entry edges are allowed", () => {
  const result = run([
    { from: "core/a/x.js", to: "core/a/y.js", kind: "import" },
    { from: "core/a/x.js", to: "core/b/index.js", kind: "import" },
    { from: "core/root.js", to: "core/b/internal.js", kind: "import" },
    { from: "core/index.js", to: "core/a/x.js", kind: "import" },
  ]);
  assert.equal(result.summary.error, 0);
  assert.equal(result.summary.rules, 1);
});

test("a cross-subdomain internal edge is an error unless explicitly allowed", () => {
  const edge = { from: "core/a/x.js", to: "core/b/internal.js", kind: "import" };
  const result = run([edge]);
  assert.equal(result.summary.error, 1);
  assert.equal(result.violations[0].rule, "core-domain-public-api");

  const allowed = run([edge], [["core/a/x.js", "core/b/internal.js"]]);
  assert.equal(allowed.summary.error, 0);
});

test("every top-level core domain must expose index.js", () => {
  const result = evaluateRules(
    { nodes: [{ id: "core/c/x.js" }], edges: [] },
    { layers, rules: [], coreDomains: { severity: "error", entry: "index.js" } },
  );
  assert.equal(result.summary.error, 1);
  assert.equal(result.violations[0].reason, "missing subdomain entry");
});

test("root core modules reach subdomains through the entry, except composition root", () => {
  const cfg = { coreRoot: { severity: "error", entry: "index.js", compositionRoot: "core/index.js" } };
  assert.equal(runWith([
    { from: "core/root.js", to: "core/b/index.js", kind: "import" },
    { from: "core/index.js", to: "core/b/internal.js", kind: "import" },
    { from: "core/root.js", to: "core/root.js", kind: "import" },
  ], cfg).summary.error, 0);

  const bad = runWith([{ from: "core/root.js", to: "core/b/internal.js", kind: "import" }], cfg);
  assert.equal(bad.summary.error, 1);
  assert.equal(bad.violations[0].rule, "core-root-public-api");
});

test("core/index.js is terminal and subdomains do not import runtime modules", () => {
  const cfg = { coreRuntime: { severity: "error", compositionRoot: "core/index.js", runtimeModules: ["core/agent.js", "core/subagent-runtime.js"] } };
  assert.equal(runWith([
    { from: "core/agent.js", to: "core/a/index.js", kind: "import" },
    { from: "core/index.js", to: "core/a/x.js", kind: "import" },
  ], cfg).summary.error, 0);

  const back = runWith([{ from: "core/a/x.js", to: "core/index.js", kind: "import" }], cfg);
  assert.equal(back.violations[0].rule, "core-runtime-boundary");

  const runtime = runWith([{ from: "core/a/x.js", to: "core/agent.js", kind: "import" }], cfg);
  assert.equal(runtime.summary.error, 1);

  const shared = runWith([{ from: "core/root.js", to: "core/agent.js", kind: "import" }], cfg);
  assert.equal(shared.violations[0].rule, "core-runtime-boundary");
});

test("port domains allow only declared accessors through the entry", () => {
  const cfg = {
    portDomains: {
      severity: "error",
      entry: "index.js",
      ports: [
        { domain: "transports", accessors: ["core/root.js"] },
      ],
    },
  };
  assert.equal(runWith([
    { from: "core/root.js", to: "core/transports/index.js", kind: "import" },
    { from: "core/transports/http.js", to: "core/transports/terminal-ws.js", kind: "import" },
  ], cfg).summary.error, 0);

  const stranger = runWith([
    { from: "core/a/x.js", to: "core/transports/index.js", kind: "import" },
  ], cfg);
  assert.equal(stranger.summary.error, 1);
  assert.equal(stranger.violations[0].rule, "core-port-boundary");

  const internalFile = runWith([
    { from: "core/root.js", to: "core/transports/http.js", kind: "import" },
  ], cfg);
  assert.equal(internalFile.summary.error, 1);
});
