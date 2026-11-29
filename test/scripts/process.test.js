"use strict";

// The process documents are themselves a merge contract: every referenced
// contract test must exist, all lanes must be declared, and the task form must
// keep the fields the integration queue relies on.

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkProcess } from "../../scripts/verify/process-check.js";

test("process documents are internally consistent", () => {
  const result = checkProcess();
  assert.deepEqual(result, { contracts: 9, tests: 12, lanes: 7, taskTemplate: "ok", ci: "ok" });
});
