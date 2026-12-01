"use strict";

// P2 parallel-development contracts: the aggregate feature list is generated
// from domain files, and the UI registry is the single assembly list.

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex } from "../../scripts/docs/features-index.js";
import { checkFeatures } from "../../scripts/verify/features-check.js";
import { checkUiFeatures } from "../../scripts/verify/ui-feature-check.js";

test("feature domains generate the checked-in aggregate", async () => {
  const index = buildIndex();
  assert.equal(index.features.length, 69);
  assert.equal(index.domains.length, 6);
  const ids = new Set(index.features.map((feature) => feature.id));
  assert.equal(ids.size, 69);
  const result = await checkFeatures();
  assert.deepEqual(result, { features: 69, domains: 6 });
});

test("UI feature registry covers views, init and boot hooks", async () => {
  const result = await checkUiFeatures();
  assert.equal(result.views, 14);
  assert.equal(result.init, 20);
  assert.equal(result.boot, 4);
});
