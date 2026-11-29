"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { KNOWN_ACTIONS, actionSpec, riskOf } from "../../../proxies/lark/actions.js";

const EXPECTED = [
  "doc.read", "doc.blocks", "doc.create", "doc.append", "doc.write",
  "drive.list", "drive.search", "drive.read", "drive.upload", "drive.export", "drive.delete",
  "sheet.read", "sheet.info", "sheet.write",
  "im.chats", "im.messages", "im.search", "im.send",
  "contact.resolve",
  "calendar.agenda", "calendar.create", "calendar.delete",
  "api",
];

test("the merged table keeps every action and no duplicates", () => {
  assert.equal(KNOWN_ACTIONS.length, 23);
  assert.equal(new Set(KNOWN_ACTIONS).size, 23);
  assert.deepEqual([...KNOWN_ACTIONS].sort(), [...EXPECTED].sort());
});

test("every action keeps a scope and a risk declaration", () => {
  for (const action of KNOWN_ACTIONS) {
    const spec = actionSpec(action);
    assert.ok(spec, action);
    assert.equal(typeof spec.scope, "string", action);
    assert.ok(spec.scope, action);
    assert.ok(typeof spec.risk === "string" || typeof spec.risk === "function", action);
  }
});

test("risk grading survives the split", () => {
  assert.equal(riskOf("doc.read"), "read");
  assert.equal(riskOf("doc.write", { mode: "replace" }), "write");
  assert.equal(riskOf("doc.write", { mode: "overwrite" }), "high");
  assert.equal(riskOf("api", { method: "DELETE" }), "high");
  assert.equal(riskOf("missing"), null);
});
