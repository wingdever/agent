"use strict";
import http from "http";
import { timingSafeEqual } from "crypto";
import { attachTerminalWebSocket } from "./terminal-ws.js";
import { serviceActor, SERVICE_SCOPES } from "../control-plane/index.js";
import { errorCode } from "../../lib/rpc-errors.js";

const LOCAL_HTTP_ACTOR = Object.freeze({ kind: "ui", id: "local-http", scopes: ["*"] });
const LOCAL_SERVICE_ACTOR = Object.freeze(serviceActor({ id: "local-service", scopes: SERVICE_SCOPES }));

function isLoopbackAddress(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1" || address === "0:0:0:0:0:0:0:1";
}

function sameSecret(provided, expected) {
  if (typeof provided !== "string" || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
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
function createAuthorizer({ token, serviceToken, uiToken }) {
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
  const authorize = createAuthorizer({ token, serviceToken, uiToken });
  return {
    name: "http",
    start(core) {
      return new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
          // Preflight carries no credentials; answering it grants nothing,
          // because the real request is still authorized below.
          const origin = req.headers.origin;
          if (origin) {
            res.setHeader("Access-Control-Allow-Origin", origin);
            res.setHeader("Vary", "Origin");
          }
          res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
          res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Agent-Token");
          if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

          // Two actor classes share this surface:
          //   - UI/owner: Authorization or X-Agent-Token; loopback non-browser
          //     callers are trusted when no UI token is configured;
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

          if (req.method === "POST" && req.url === "/api/call") return serveApiCall(core, req, res, actor);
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
