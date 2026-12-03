"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { applyProfilePermissions, permissionFor } from "../../core/policy/index.js";

test("profile tool permissions override only the tools they name", () => {
  const base = { default: "ask", tools: new Map([["bash", "ask"], ["read", "allow"]]) };
  const merged = applyProfilePermissions(base, { bash: "allow", read: "deny" });
  assert.equal(permissionFor(merged, "bash"), "allow");
  assert.equal(permissionFor(merged, "read"), "deny");
  assert.equal(permissionFor(merged, "write"), "ask", "unlisted tools keep the deployment default");
  assert.equal(permissionFor(base, "bash"), "ask", "the deployment baseline is not mutated");
});

test("invalid profile overrides fail closed to ask and accept the array form", () => {
  const merged = applyProfilePermissions(
    { default: "deny", tools: new Map() },
    [{ name: "bash", permission: "allow" }, { name: "read", permission: "nope" }],
  );
  assert.equal(permissionFor(merged, "bash"), "allow");
  assert.equal(permissionFor(merged, "read"), "ask");
  assert.equal(permissionFor(merged, "edit"), "deny", "the deployment default still applies");
});
