"use strict";
import http from "http";
import { attachTerminalWebSocket } from "./terminal-ws.js";
import { serviceActor, SERVICE_SCOPES } from "../control-plane/index.js";

const LOCAL_HTTP_ACTOR = Object.freeze({ kind: "ui", id: "local-http", scopes: ["*"] });
const LOCAL_SERVICE_ACTOR = Object.freeze(serviceActor({ id: "local-service", scopes: SERVICE_SCOPES }));

function isLoopbackAddress(address) {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1" || address === "0:0:0:0:0:0:0:1";
}

function sameSecret(provided, expected) {
  return typeof provided === "string" && provided.length === expected.length && provided === expected;
}

// HTTP transport: REST + SSE. It knows only the RPC registry's streaming flag;
// it never special-cases domain command names.
function createHttpTransport(options = {}) {
  const port = options.port === undefined ? (process.env.AGENT_PORT || 18765) : options.port;
  const host = options.host || "127.0.0.1";
  const token = options.token === undefined ? (process.env.AGENT_API_TOKEN || "") : String(options.token || "");
  const serviceToken = options.serviceToken === undefined ? (process.env.AGENT_SERVICE_TOKEN || "") : String(options.serviceToken || "");
  return {
    name: "http",
    start(core) {
      return new Promise((resolve, reject) => {
        const server = http.createServer((req, res) => {
          const origin = req.headers.origin || "*";
          res.setHeader("Access-Control-Allow-Origin", origin);
          res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
          res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Agent-Token");
          if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

          // Two actor classes share this surface:
          //   - UI/owner: Authorization or X-Agent-Token, loopback when no UI
          //     token is configured;
          //   - service: X-Agent-Service-Token only, limited to host.* commands.
          // A request that presents a service header is never downgraded to UI;
          // a bad service token is a failed authentication, not an anonymous
          // local call.
          const uiProvided = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "") || String(req.headers["x-agent-token"] || "");
          const serviceProvided = String(req.headers["x-agent-service-token"] || "");
          const serviceOk = Boolean(serviceToken) && sameSecret(serviceProvided, serviceToken);
          if (serviceProvided && !serviceOk) {
            res.writeHead(401, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ error: "unauthorized service token" }));
          }
          const uiOk = token ? sameSecret(uiProvided, token) : isLoopbackAddress(req.socket.remoteAddress);
          if (!serviceOk && !uiOk) {
            res.writeHead(token ? 401 : 403, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ error: token ? "unauthorized" : "remote callers require AGENT_API_TOKEN" }));
          }
          const actor = serviceOk ? LOCAL_SERVICE_ACTOR : LOCAL_HTTP_ACTOR;

          if (req.method === "POST" && req.url === "/api/call") {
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
                  const result = await core.rpc.handle(fn, params, { onEvent, onCancel, actor });
                  res.write("data: " + JSON.stringify({ callId, type: "result", result: result ?? null }) + "\n\n");
                } catch (err) {
                  res.write("data: " + JSON.stringify({ callId, type: "error", error: String(err.message || err) }) + "\n\n");
                }
                res.write("data: [DONE]\n\n");
                return res.end();
              }

              try {
                const result = await core.rpc.handle(fn, params, { onEvent, actor });
                res.writeHead(200, { "Content-Type": "application/json" });
                return res.end(JSON.stringify(result ?? null));
              } catch (err) {
                res.writeHead(400, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ error: String(err.message || err) }));
              }
            });
            return;
          }
          res.writeHead(404); res.end("not found");
        });
        server.on("error", reject);
        server.listen(port, host, () => {
          console.log("[http] listening on http://" + host + ":" + port);
          attachTerminalWebSocket(server, core);
          resolve(server);
        });
      });
    },
  };
}

const __exports = { createHttpTransport };
export { createHttpTransport };
export default __exports;
