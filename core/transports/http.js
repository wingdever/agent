"use strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { timingSafeEqual, createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { attachTerminalWebSocket } from "./terminal-ws.js";
import { serviceActor, SERVICE_SCOPES } from "../control-plane/index.js";
import { errorCode } from "../../lib/rpc-errors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WEB_ROOT = path.resolve(__dirname, "../../ui/web");
const SESSION_COOKIE = "agent_session";
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const LOGIN_WINDOW_MS = 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 5;

const LOCAL_HTTP_ACTOR = Object.freeze({ kind: "ui", id: "local-http", scopes: ["*"] });
const LOCAL_SERVICE_ACTOR = Object.freeze(serviceActor({ id: "local-service", scopes: SERVICE_SCOPES }));

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

function isLoopbackAddress(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1" || address === "0:0:0:0:0:0:0:1";
}

function sameSecret(provided, expected) {
  if (typeof provided !== "string" || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseCookies(header) {
  const out = Object.create(null);
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) out[name] = decodeURIComponent(value);
  }
  return out;
}

function signSessionPayload(payload, secret) {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function createSessionValue(secret, now = Date.now()) {
  const exp = now + SESSION_MAX_AGE_SECONDS * 1000;
  const payload = `v1.${exp}`;
  return `${payload}.${signSessionPayload(payload, secret)}`;
}

function verifySessionValue(value, secret, now = Date.now()) {
  if (typeof value !== "string" || !secret) return false;
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp <= now) return false;
  const expected = signSessionPayload(`v1.${parts[1]}`, secret);
  return sameSecret(parts[2], expected);
}

function sessionCookie(value, { secure, maxAge = SESSION_MAX_AGE_SECONDS } = {}) {
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

function hasValidSession(req, secret) {
  if (!secret) return false;
  const cookies = parseCookies(req.headers.cookie);
  return verifySessionValue(cookies[SESSION_COOKIE], secret);
}

// Browsers attach Origin (and Sec-Fetch-Site) to cross-origin fetches, to
// same-origin POSTs and to every WebSocket handshake. A request carrying either
// header came from a page, and a page on any website can reach 127.0.0.1, so
// being on loopback proves nothing for it: it must present a token. Requests
// without them (node clients, curl, the ACP bridge) keep loopback trust.
function isBrowserRequest(req) {
  return Boolean(req.headers.origin || req.headers["sec-fetch-site"]);
}

// Decide who a request is. `uiProvided` is the UI token the caller presented
// (header for HTTP, query parameter for WebSocket). Returns
// { actor } on success or { status, error } on failure.
function createAuthorizer({ token, serviceToken, uiToken, authToken }) {
  return function authorize(req, uiProvided) {
    const serviceProvided = String(req.headers["x-agent-service-token"] || "");
    if (serviceProvided) {
      // A request that presents a service header is never downgraded to UI;
      // a bad service token is a failed authentication, not an anonymous call.
      if (serviceToken && sameSecret(serviceProvided, serviceToken)) return { actor: LOCAL_SERVICE_ACTOR };
      return { status: 401, error: "unauthorized service token" };
    }
    if (token) {
      if (sameSecret(uiProvided, token)) return { actor: LOCAL_HTTP_ACTOR };
      return { status: 401, error: "unauthorized" };
    }
    if (isBrowserRequest(req)) {
      if (uiToken && sameSecret(uiProvided, uiToken)) return { actor: LOCAL_HTTP_ACTOR };
      if (authToken && hasValidSession(req, authToken)) return { actor: LOCAL_HTTP_ACTOR };
      return { status: 401, error: "browser callers require the UI token" };
    }
    if (isLoopbackAddress(req.socket.remoteAddress)) return { actor: LOCAL_HTTP_ACTOR };
    return { status: 403, error: "remote callers require AGENT_API_TOKEN" };
  };
}

// POST /api/call for an already-authorized actor: plain JSON for ordinary
// commands, SSE for streaming ones. Shared by the local HTTP listener and the
// remote (mutual TLS) listener, which differ only in how they find the actor.
function serveApiCall(core, req, res, actor) {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    let payload;
    try { payload = JSON.parse(body || "{}"); } catch (_) { res.writeHead(400); return res.end("bad json"); }
    const fn = payload.fn;
    const params = payload.params || {};
    const callId = payload.callId || "";
    const onEvent = (e) => {
      if (res.writableEnded || res.destroyed) return;
      res.write("data: " + JSON.stringify(Object.assign({ callId }, e)) + "\n\n");
    };
    const onCancel = (fn2) => {
      if (!res.writableEnded && !res.destroyed) res.once("close", fn2);
    };

    if (core.rpc.isStreaming(fn)) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
      try {
        const result = await core.rpc.handle(fn, params, { onEvent, onCancel, actor, uiId: payload.uiId || null });
        res.write("data: " + JSON.stringify({ callId, type: "result", result: result ?? null }) + "\n\n");
      } catch (err) {
        res.write("data: " + JSON.stringify({ callId, type: "error", error: String(err.message || err), code: errorCode(err) }) + "\n\n");
      }
      res.write("data: [DONE]\n\n");
      return res.end();
    }

    try {
      const result = await core.rpc.handle(fn, params, { onEvent, actor, uiId: payload.uiId || null });
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(result ?? null));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: String(err.message || err), code: errorCode(err) }));
    }
  });
}

function readJsonBody(req, limit = 16 * 1024) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (Buffer.byteLength(body) > limit) { resolve(null); req.destroy(); }
    });
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); } catch (_) { resolve(null); }
    });
    req.on("error", () => resolve(null));
  });
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(body));
}

function sendText(res, status, text, headers = {}) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...headers });
  res.end(text);
}

function loginPage() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>登录 · Agent</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #111418; color: #e6e9ef; font-family: system-ui, sans-serif; }
  form { width: min(360px, 88vw); padding: 24px; border: 1px solid #2a3038; border-radius: 12px; background: #171b21; display: flex; flex-direction: column; gap: 12px; }
  h1 { margin: 0 0 4px; font-size: 18px; font-weight: 600; }
  input { padding: 10px 12px; border-radius: 8px; border: 1px solid #343b45; background: #0e1115; color: inherit; font-size: 15px; }
  button { padding: 10px 12px; border-radius: 8px; border: 0; background: #3b82f6; color: #fff; font-size: 15px; cursor: pointer; }
  button:disabled { opacity: .6; cursor: default; }
  p { margin: 0; min-height: 1.2em; color: #f87171; font-size: 13px; }
</style>
</head>
<body>
<form id="login-form">
  <h1>Agent 登录</h1>
  <input id="token" name="token" type="password" autocomplete="current-password" placeholder="访问令牌" autofocus required />
  <button id="submit" type="submit">登录</button>
  <p id="error"></p>
</form>
<script>
(function () {
  var form = document.getElementById("login-form");
  var input = document.getElementById("token");
  var button = document.getElementById("submit");
  var error = document.getElementById("error");
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    error.textContent = "";
    button.disabled = true;
    fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: input.value }),
    }).then(function (res) {
      if (res.ok) { window.location.href = "/"; return; }
      error.textContent = "令牌不正确";
    }).catch(function () {
      error.textContent = "登录失败，请重试";
    }).finally(function () { button.disabled = false; });
  });
})();
</script>
</body>
</html>
`;
}

function resolveStaticFile(webRoot, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch (_) { return null; }
  if (decoded.includes("\0")) return null;
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const root = path.resolve(webRoot);
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  try {
    const realRoot = fs.realpathSync(root);
    const realTarget = fs.realpathSync(target);
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) return null;
    const stat = fs.statSync(realTarget);
    if (!stat.isFile()) return null;
    return realTarget;
  } catch (_) {
    return null;
  }
}

// HTTP transport: REST + SSE. It knows only the RPC registry's streaming flag;
// it never special-cases domain command names.
function createHttpTransport(options = {}) {
  const port = options.port === undefined ? (process.env.AGENT_PORT || 18765) : options.port;
  const host = options.host || "127.0.0.1";
  const token = options.token === undefined ? (process.env.AGENT_API_TOKEN || "") : String(options.token || "");
  const serviceToken = options.serviceToken === undefined ? (process.env.AGENT_SERVICE_TOKEN || "") : String(options.serviceToken || "");
  // Per-launch secret handed to the app's own window; lets that page through
  // the browser-origin gate when no AGENT_API_TOKEN is configured.
  const uiToken = String(options.uiToken || "");
  // Single-user self-hosted web login: token from env, signed cookie session.
  const authToken = options.authToken === undefined ? String(process.env.AGENT_AUTH_TOKEN || "") : String(options.authToken || "");
  const publicOrigin = String(options.publicOrigin || process.env.AGENT_PUBLIC_ORIGIN || "").replace(/\/+$/, "");
  const webRoot = options.webRoot || DEFAULT_WEB_ROOT;
  const secureCookies = publicOrigin.startsWith("https://");
  const loginAttempts = new Map();
  const authorize = createAuthorizer({ token, serviceToken, uiToken, authToken });

  function loginAllowed(ip) {
    const now = Date.now();
    const entry = loginAttempts.get(ip);
    if (!entry || now - entry.windowStart > LOGIN_WINDOW_MS) {
      loginAttempts.set(ip, { windowStart: now, count: 0 });
      return true;
    }
    return entry.count < LOGIN_MAX_ATTEMPTS;
  }

  function noteLoginFailure(ip) {
    const entry = loginAttempts.get(ip);
    if (entry) entry.count += 1;
  }

  return {
    name: "http",
    start(core) {
      return new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
          const origin = req.headers.origin;
          if (origin) {
            res.setHeader("Access-Control-Allow-Origin", origin);
            res.setHeader("Vary", "Origin");
          }
          res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
          res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Agent-Token");
          if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

          const url = new URL(req.url || "/", "http://localhost");
          const pathname = url.pathname;

          if (req.method === "GET" && pathname === "/healthz") {
            return sendJson(res, 200, { ok: true });
          }
          if (req.method === "GET" && pathname === "/api/auth") {
            return sendJson(res, 200, { authenticated: authToken ? hasValidSession(req, authToken) : false, loginRequired: Boolean(authToken) });
          }
          if (req.method === "POST" && pathname === "/api/login") {
            const ip = req.socket.remoteAddress || "unknown";
            if (!loginAllowed(ip)) return sendJson(res, 429, { error: "too many attempts" });
            return readJsonBody(req).then((payload) => {
              const provided = payload && typeof payload.token === "string" ? payload.token : "";
              if (!authToken || !sameSecret(provided, authToken)) {
                noteLoginFailure(ip);
                return sendJson(res, 401, { error: "unauthorized" });
              }
              const value = createSessionValue(authToken);
              return sendJson(res, 200, { ok: true }, {
                "Set-Cookie": sessionCookie(value, { secure: secureCookies }),
              });
            });
          }
          if (req.method === "POST" && pathname === "/api/logout") {
            return sendJson(res, 200, { ok: true }, {
              "Set-Cookie": sessionCookie("", { secure: secureCookies, maxAge: 0 }),
            });
          }

          if (req.method === "GET" && pathname === "/login") {
            if (!authToken || hasValidSession(req, authToken)) {
              res.writeHead(302, { Location: "/" });
              return res.end();
            }
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
            return res.end(loginPage());
          }

          if (req.method === "GET" && !pathname.startsWith("/api/")) {
            if (authToken && (pathname === "/" || pathname === "/index.html") && !hasValidSession(req, authToken)) {
              res.writeHead(302, { Location: "/login", "Cache-Control": "no-store" });
              return res.end();
            }
            const file = resolveStaticFile(webRoot, pathname);
            if (!file) return sendText(res, 404, "not found");
            const ext = path.extname(file);
            const isHtml = ext === ".html";
            res.writeHead(200, {
              "Content-Type": CONTENT_TYPES[ext] || "application/octet-stream",
              "Cache-Control": isHtml ? "no-store" : "public, max-age=300",
            });
            return fs.createReadStream(file).pipe(res);
          }

          // Two actor classes share /api/call:
          //   - UI/owner: Authorization or X-Agent-Token, or the signed login
          //     cookie; loopback non-browser callers are trusted when no UI
          //     token is configured;
          //   - service: X-Agent-Service-Token only, limited to host.* commands.
          const uiProvided = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "") || String(req.headers["x-agent-token"] || "");
          const auth = authorize(req, uiProvided);
          if (!auth.actor) {
            // Never let an unauthenticated page read the reason.
            res.removeHeader("Access-Control-Allow-Origin");
            res.writeHead(auth.status, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ error: auth.error }));
          }
          const actor = auth.actor;

          if (req.method === "POST" && pathname === "/api/call") {
            const reqOrigin = req.headers.origin;
            if (!uiProvided && isBrowserRequest(req) && reqOrigin && !req.headers["x-agent-service-token"]) {
              const allowedOrigins = new Set();
              if (publicOrigin) allowedOrigins.add(publicOrigin);
              if (req.headers.host) {
                allowedOrigins.add(`http://${req.headers.host}`);
                allowedOrigins.add(`https://${req.headers.host}`);
              }
              if (!allowedOrigins.has(reqOrigin)) {
                res.removeHeader("Access-Control-Allow-Origin");
                return sendJson(res, 403, { error: "origin not allowed" });
              }
            }
            return serveApiCall(core, req, res, actor);
          }
          res.writeHead(404); res.end("not found");
        });
        server.on("error", reject);
        server.listen(port, host, () => {
          console.log("[http] listening on http://" + host + ":" + port);
          attachTerminalWebSocket(server, core, { authorize });
          resolve(server);
        });
      });
    },
  };
}

const __exports = { createHttpTransport, createAuthorizer, serveApiCall };
export { createHttpTransport, createAuthorizer, serveApiCall };
export default __exports;
