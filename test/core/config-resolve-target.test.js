"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveTarget, readProviders, enabledModels } from "../../core/config/index.js";

test("resolveTarget uses the fallback provider's own model when both provider and model are unmatched", () => {
  const providers = readProviders();
  const fallback = providers.find((p) => enabledModels(p).length > 0);
  assert.ok(fallback, "expected at least one enabled provider");
  const target = resolveTarget({ provider: "local-mock", model: "mock-model", settings: {} });
  assert.equal(target.provider, fallback.name);
  assert.ok(enabledModels(fallback).some((m) => m.name === target.model));
});

test("resolveTarget resolves an explicit provider and its enabled model", () => {
  const fallback = readProviders().find((p) => enabledModels(p).length > 0);
  const wanted = enabledModels(fallback)[0].name;
  const target = resolveTarget({ provider: fallback.name, model: wanted, settings: {} });
  assert.equal(target.provider, fallback.name);
  assert.equal(target.model, wanted);
});
