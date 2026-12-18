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

test("readPermissions accepts the spec object form and the UI array form", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { readPermissions } = await import("../../core/policy/permissions.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "perm-"));
  try {
    const objectFile = path.join(dir, "object.json");
    fs.writeFileSync(objectFile, JSON.stringify({ default: "allow", tools: { bash: "ask", write: "deny", edit: "bogus" } }));
    const fromObject = readPermissions(objectFile);
    assert.equal(permissionFor(fromObject, "bash"), "ask", "per-tool levels in the object form are honoured");
    assert.equal(permissionFor(fromObject, "write"), "deny");
    assert.equal(permissionFor(fromObject, "edit"), "ask", "invalid levels fail closed");
    assert.equal(permissionFor(fromObject, "read"), "allow", "unlisted tools use the default");

    const arrayFile = path.join(dir, "array.json");
    fs.writeFileSync(arrayFile, JSON.stringify({ default: "ask", tools: [{ name: "bash", permission: "deny" }] }));
    assert.equal(permissionFor(readPermissions(arrayFile), "bash"), "deny");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
