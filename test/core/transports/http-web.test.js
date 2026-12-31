"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHttpTransport } from "../../../core/transports/http.js";

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

function stubCore() {
  const calls = [];
  return {
    calls,
    logger: console,
    rpc: {
      isStreaming: () => false,
      handle: async (fn, params, options) => {
        calls.push({ fn, actor: options.actor });
        return { ok: true };
      },
    },
  };
}

function rawGet(port, requestPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: requestPath, method: "GET" }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
}

test("self-hosted web login sets a signed cookie, gates /, and serves static files", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-web-test-"));
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>home</title>");
  fs.writeFileSync(path.join(dir, "app.js"), "console.log('app');");
  const core = stubCore();
  const server = await createHttpTransport({
    port: 0,
    authToken: "home-secret",
    publicOrigin: "https://agent.example",
    webRoot: dir,
  }).start(core);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${base}/healthz`);
    assert.deepEqual(await health.json(), { ok: true });

    const root = await fetch(`${base}/`, { redirect: "manual" });
    assert.equal(root.status, 302);
    assert.equal(root.headers.get("location"), "/login");

    const login = await fetch(`${base}/login`);
    assert.equal(login.status, 200);
    assert.match(await login.text(), /\/api\/login/);

    const bad = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "wrong" }),
    });
    assert.equal(bad.status, 401);

    const ok = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "home-secret" }),
    });
    assert.equal(ok.status, 200);
    const setCookie = ok.headers.get("set-cookie") || "";
    assert.match(setCookie, /agent_session=/);
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Secure/);
    const cookie = setCookie.split(";")[0];

    const home = await fetch(`${base}/`, { headers: { Cookie: cookie } });
    assert.equal(home.status, 200);
    assert.match(await home.text(), /home/);

    const asset = await fetch(`${base}/app.js`);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get("content-type"), /javascript/);

    const body = JSON.stringify({ fn: "config.get", params: {} });
    const called = await fetch(`${base}/api/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://agent.example", Cookie: cookie },
      body,
    });
    assert.equal(called.status, 200);
    assert.deepEqual(await called.json(), { ok: true });
    assert.equal(core.calls.length, 1);

    const crossSite = await fetch(`${base}/api/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example", Cookie: cookie },
      body,
    });
    assert.equal(crossSite.status, 403);
    assert.equal(core.calls.length, 1);

    const noCookie = await fetch(`${base}/api/call`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://agent.example" },
      body,
    });
    assert.equal(noCookie.status, 401);

    assert.equal(await rawGet(server.address().port, "/..%2f..%2fetc/passwd"), 404);

    const logout = await fetch(`${base}/api/logout`, { method: "POST", headers: { Cookie: cookie } });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get("set-cookie") || "", /Max-Age=0/);
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("without AGENT_AUTH_TOKEN the static UI is served directly", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-web-test-"));
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>open</title>");
  const server = await createHttpTransport({ port: 0, webRoot: dir }).start(stubCore());
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /open/);
  } finally {
    await close(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
