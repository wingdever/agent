"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveTarget, enabledModels } from "../../core/config/index.js";

const PROVIDERS = [
  { name: "empty-provider", base_url: null, api_key: null, models: [] },
  {
    name: "fallback",
    base_url: "http://fallback",
    api_key: "k",
    models: [{ name: "fallback-model", enabled: true }],
  },
  {
    name: "other",
    base_url: "http://other",
    api_key: "k2",
    models: [{ name: "other-model", enabled: true }],
  },
];

test("resolveTarget uses the fallback provider's own model when both provider and model are unmatched", () => {
  const fallback = PROVIDERS.find((p) => enabledModels(p).length > 0);
  assert.ok(fallback, "fixture has an enabled provider");
  const target = resolveTarget({
    provider: "local-mock",
    model: "mock-model",
    providers: PROVIDERS,
    settings: {},
  });
  assert.equal(target.provider, fallback.name);
  assert.ok(enabledModels(fallback).some((m) => m.name === target.model));
});

test("resolveTarget resolves an explicit provider and its enabled model", () => {
  const fallback = PROVIDERS.find((p) => enabledModels(p).length > 0);
  const wanted = enabledModels(fallback)[0].name;
  const target = resolveTarget({
    provider: fallback.name,
    model: wanted,
    providers: PROVIDERS,
    settings: {},
  });
  assert.equal(target.provider, fallback.name);
  assert.equal(target.model, wanted);
});

test("resolveTarget never pairs a provider with a model from another provider", () => {
  const target = resolveTarget({
    provider: "fallback",
    model: "other-model",
    providers: PROVIDERS,
    settings: {},
  });
  assert.equal(target.provider, "other");
  assert.equal(target.model, "other-model");
  assert.equal(target.baseUrl, "http://other");
});
