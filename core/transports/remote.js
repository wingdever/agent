"use strict";

// Remote listener (agent-specs docs/v2/remote/auth.md): HTTPS with client
// certificates. The TLS handshake proves the client holds its key; a client
// whose key is in remote/authorized_keys calls as the owner, any other client
// may only call remote.pair. After that it is the same /api/call as the local
// listener. Off unless settings.remote.enabled (or AGENT_REMOTE_PORT) is set.

import https from "https";
import os from "os";
import { X509Certificate } from "crypto";
import { serveApiCall } from "./http.js";
import { errorCode, rpcError } from "../../lib/rpc-errors.js";

export const DEFAULT_REMOTE_PORT = 18766;

function peerSpki(socket) {
  const cert = socket.getPeerCertificate && socket.getPeerCertificate(true);
  if (!cert || !cert.raw) return null;
  try {
    return new X509Certificate(cert.raw).publicKey.export({ type: "spki", format: "der" });
  } catch (_) {
    return null;
  }
}

// The address a phone on the same network would use.
function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === "IPv4" && !item.internal) return item.address;
    }
  }
  return "127.0.0.1";
}

function sendJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(value));
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => resolve(body));
  });
}

export function createRemoteTransport(options = {}) {
  const port = options.port === undefined ? DEFAULT_REMOTE_PORT : options.port;
  const host = options.host || "0.0.0.0";
  return {
    name: "remote",
    start(core) {
      const remote = core.remote;
      if (!remote) throw new Error("remote transport requires core.remote");
      return new Promise((resolve, reject) => {
        const server = https.createServer({
          ...remote.tlsCredentials(),
          requestCert: true,
          rejectUnauthorized: false, // self-signed clients: checked against authorized_keys below
        }, async (req, res) => {
          if (req.method !== "POST" || req.url !== "/api/call") { res.writeHead(404); return res.end("not found"); }
          const spki = peerSpki(req.socket);
          const client = remote.identify(spki);
          if (client) {
            const actor = { kind: "ui", id: "remote:" + client.fingerprint, scopes: ["*"] };
            return serveApiCall(core, req, res, actor);
          }
          // Not paired: the one command allowed is remote.pair.
          let payload;
          try { payload = JSON.parse((await readBody(req)) || "{}"); } catch (_) { return sendJson(res, 400, { error: "bad json", code: "invalid_params" }); }
          try {
            if (payload.fn !== "remote.pair") throw rpcError("unpaired", "this device is not paired with the agent");
            const result = await remote.pair(spki, payload.params || {});
            return sendJson(res, 200, result);
          } catch (err) {
            return sendJson(res, errorCode(err) === "unpaired" ? 401 : 400, { error: String(err.message || err), code: errorCode(err) });
          }
        });
        server.on("error", reject);
        server.listen(port, host, () => {
          const actual = server.address().port;
          remote.url = options.publicUrl || ("https://" + (host === "0.0.0.0" ? lanAddress() : host) + ":" + actual);
          console.log("[remote] listening on " + remote.url + " (host key " + remote.hostKey().fingerprint + ")");
          resolve(server);
        });
      });
    },
  };
}

const __exports = { createRemoteTransport, DEFAULT_REMOTE_PORT };
export default __exports;
