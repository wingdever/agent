"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Lifecycle } from "../../core/lifecycle.js";

test("dispose runs registered cleanups in reverse construction order", async () => {
  const calls = [];
  const lifecycle = new Lifecycle();
  lifecycle
    .add("store", () => calls.push("store"))
    .add("mcp", () => calls.push("mcp"))
    .add("schedule", () => calls.push("schedule"));

  await lifecycle.dispose();
  assert.deepEqual(calls, ["schedule", "mcp", "store"]);
});

test("one failing cleanup does not stop the rest, and dispose reports it", async () => {
  const calls = [];
  const lifecycle = new Lifecycle({ logger: { error() {} } });
  lifecycle
    .add("store", () => calls.push("store"))
    .add("browser", () => { calls.push("browser"); throw new Error("chromium stuck"); })
    .add("jobs", () => calls.push("jobs"));

  await assert.rejects(lifecycle.dispose(), /browser: chromium stuck/);
  assert.deepEqual(calls, ["jobs", "browser", "store"]);
});

test("dispose is idempotent and refuses late registrations", async () => {
  const lifecycle = new Lifecycle();
  lifecycle.add("store", () => {});
  await lifecycle.dispose();
  await lifecycle.dispose();
  assert.throws(() => lifecycle.add("late", () => {}), /after dispose/);
});

test("core registers every process-level service", async () => {
  const source = await readFile(new URL("../../core/index.js", import.meta.url), "utf8");
  for (const name of ["store", "mcp", "jobs", "terminals", "lsp", "workflow", "browser", "schedule"]) {
    assert.match(source, new RegExp(`lifecycle\\.add\\("${name}"`), `missing lifecycle.add("${name}")`);
  }
  assert.match(source, /core\.dispose\s*=\s*\(\)\s*=>\s*lifecycle\.dispose\(\)/);
});
