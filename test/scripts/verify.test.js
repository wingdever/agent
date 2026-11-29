"use strict";

// The verify kit is itself a contract: a clean tree must pass the static
// registry checks and report its counts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRegistry } from "../../scripts/verify/registry-check.js";

test("registry check passes on the current tree", async () => {
  const result = await checkRegistry();
  assert.ok(result.tools >= 60);
  assert.ok(result.nodes >= 10);
  assert.ok(result.builtins >= 3);
  assert.ok(result.channels >= 3);
  assert.ok(result.proxies >= 2);
});
