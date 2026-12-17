"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { createProviderHandlers } from "../../../core/device-link/providers.js";
import { createDeviceLinkRouter } from "../../../core/device-link/router.js";

function store(seed = {}) {
  const data = { llm: [], asr: [], t9n: [], ...seed };
  return {
    data,
    readProviders: (type = "llm") => data[type].map((p) => ({ ...p })),
    writeProviders: (list, type = "llm") => { data[type] = list.map((p) => ({ ...p })); },
  };
}

test("get defaults to llm and returns the providers array", () => {
  const s = store({ llm: [{ name: "deepseek", api_key: "k" }] });
  const h = createProviderHandlers(s);
  assert.deepEqual(h["device.config.providers.get"](), { providers: [{ name: "deepseek", api_key: "k" }] });
});

test("get honors type routing", () => {
  const s = store({ asr: [{ name: "asr", model: "m" }] });
  const h = createProviderHandlers(s);
  assert.deepEqual(h["device.config.providers.get"]({ type: "asr" }), { providers: [{ name: "asr", model: "m" }] });
});

test("invalid type is rejected", () => {
  const h = createProviderHandlers(store());
  assert.throws(() => h["device.config.providers.get"]({ type: "bogus" }), /invalid provider type/);
});

test("upsert merges by name and keeps unmentioned entries", () => {
  const s = store({ llm: [{ name: "a", api_key: "old" }, { name: "b", api_key: "bkey" }] });
  const h = createProviderHandlers(s);
  const res = h["device.config.providers.upsert"]({ payload: [{ name: "a", base_url: "http://x" }] });
  assert.deepEqual(res, { ok: true, applied: ["a"] });
  assert.deepEqual(s.data.llm, [
    { name: "a", api_key: "old", base_url: "http://x" },
    { name: "b", api_key: "bkey" },
  ]);
});

test("upsert overwrites fields of the named entry, including api_key", () => {
  const s = store({ llm: [{ name: "a", api_key: "keepme" }] });
  const h = createProviderHandlers(s);
  h["device.config.providers.upsert"]({ payload: [{ name: "a", api_key: "newkey" }] });
  assert.equal(s.data.llm[0].api_key, "newkey");
});

test("sync replace overwrites the whole list", () => {
  const s = store({ llm: [{ name: "old" }] });
  const h = createProviderHandlers(s);
  h["device.config.providers.sync"]({ providers: [{ name: "new", api_key: "k" }], mode: "replace" });
  assert.deepEqual(s.data.llm, [{ name: "new", api_key: "k" }]);
});

test("sync merge keeps peer api_key when incoming is empty", () => {
  const s = store({ llm: [{ name: "deepseek", api_key: "peerkey", models: [] }] });
  const h = createProviderHandlers(s);
  h["device.config.providers.sync"]({
    providers: [{ name: "deepseek", base_url: "http://peer", api_key: "" }],
    mode: "merge",
  });
  assert.equal(s.data.llm[0].api_key, "peerkey");
  assert.equal(s.data.llm[0].base_url, "http://peer");
});

test("sync merge adds new providers not present locally", () => {
  const s = store({ llm: [] });
  const h = createProviderHandlers(s);
  h["device.config.providers.sync"]({ providers: [{ name: "fresh", api_key: "k" }] });
  assert.equal(s.data.llm.length, 1);
  assert.equal(s.data.llm[0].name, "fresh");
});

test("sync rejects invalid mode", () => {
  const h = createProviderHandlers(store());
  assert.throws(() => h["device.config.providers.sync"]({ providers: [], mode: "append" }), /invalid sync mode/);
});

test("handlers register into the device-link router", () => {
  const s = store();
  const h = createProviderHandlers(s);
  const router = createDeviceLinkRouter({ handlers: h });
  const res = router.handle({ fn: "device.config.providers.get", callId: "1" });
  assert.deepEqual(res, { callId: "1", result: { providers: [] } });
  assert.ok(router.capabilities().includes("device.config.providers.upsert"));
});
