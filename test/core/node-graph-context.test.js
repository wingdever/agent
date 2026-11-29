"use strict";

// The node-graph turn context is the only place services reach the tool
// executor. Capabilities must be part of that bag; otherwise channel/lark
// shells see `exec.capabilities === undefined` and report "unavailable" in the
// default engine.

import { test } from "node:test";
import assert from "node:assert/strict";
import nodeGraph from "../../core/loops/node-graph.js";

const { NodeGraphEngine } = nodeGraph;

test("node-graph forwards the account capability surface to tool execution", () => {
  const capabilities = { proxy() {}, channels: null };
  const core = {
    capabilities,
    store: null,
    agent: null,
  };
  const agent = { sessionId: 1, profile: null };
  const turnHandle = { signal: null, turn: { row: null, stepSeq: 0 } };
  const engine = new NodeGraphEngine();
  const ctx = engine._context(core, agent, turnHandle, { messages: [] }, () => {});

  assert.equal(ctx.services.capabilities, capabilities);
  assert.equal(ctx.session.id, 1);
  assert.equal(ctx.session.persist, false);
});
