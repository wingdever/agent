"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHttpTransport } from "../../../core/transports/http.js";

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test("HTTP calls inject the local UI actor and enforce a configured token", async () => {
  let seen = null;
  const core = {
    logger: console,
    rpc: {
      isStreaming: () => false,
      handle: async (fn, params, options) => {
        seen = { fn, params, actor: options.actor };
        return { ok: true };
      },
    },
  };
  const server = await createHttpTransport({ port: 0, token: "s3cret" }).start(core);
  const url = "http://127.0.0.1:" + server.address().port + "/api/call";
  const body = JSON.stringify({ fn: "config.get", params: {} });
  try {
    let response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized" });

    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer s3cret" },
      body,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(seen.fn, "config.get");
    assert.deepEqual(seen.actor, { kind: "ui", id: "local-http", scopes: ["*"] });
  } finally {
    await close(server);
  }
});

test("HTTP service token injects a service actor and never becomes UI", async () => {
  let seen = null;
  const core = {
    logger: console,
    rpc: {
      isStreaming: () => false,
      handle: async (fn, params, options) => {
        seen = { fn, params, actor: options.actor };
        return { ok: true };
      },
    },
  };
  const server = await createHttpTransport({ port: 0, token: "ui-secret", serviceToken: "svc-secret" }).start(core);
  const url = "http://127.0.0.1:" + server.address().port + "/api/call";
  const body = JSON.stringify({ fn: "host.session.list", params: {} });
  try {
    let response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Agent-Service-Token": "svc-secret" },
      body,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(seen.fn, "host.session.list");
    assert.deepEqual(seen.actor, {
      kind: "service",
      id: "local-service",
      sessionId: null,
      profileId: null,
      scopes: ["host.session", "host.chat", "host.interaction"],
      tokenId: null,
    });

    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer ui-secret",
        "X-Agent-Service-Token": "wrong",
      },
      body,
    });
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized service token" });
  } finally {
    await close(server);
  }
});
