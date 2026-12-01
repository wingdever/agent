"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { redact } from "../../../core/control-plane/redact.js";

test("audit redaction removes credential keys recursively", () => {
  const value = redact({
    apiKey: "sk-live",
    nested: { token: "t", password: "p", ok: "keep" },
    headers: { Authorization: "Bearer x" },
    list: [{ secret: "s" }, "visible"],
    custom: { privateKey: "k" },
  }, ["custom.privateKey"]);
  assert.equal(value.apiKey, "[redacted]");
  assert.equal(value.nested.token, "[redacted]");
  assert.equal(value.nested.password, "[redacted]");
  assert.equal(value.nested.ok, "keep");
  assert.equal(value.headers, "[redacted]");
  assert.equal(value.list[0].secret, "[redacted]");
  assert.equal(value.list[1], "visible");
});
