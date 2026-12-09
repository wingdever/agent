"use strict";

// Minimal HTTP stand-in for the independent channel service, used by the
// agent-side consumer e2e tests. It exposes only the surface the consumer
// talks to: POST /proactive (outbound) and GET /messages/subscribe (SSE).
// No platform driver, no history db, no lock — those live in channel-service.
//
// The consumer treats a frame as a message only when it has an eventId and is
// not a "snapshot" frame; publish() forwards whatever it is given.

import http from "node:http";

export function createFakeService({ log = () => {} } = {}) {
  let server = null;
  let port = 0;
  /** @type {Set<{res: Object, instanceId: string|null}>} */
  const subscribers = new Set();
  const sent = [];
  let pending = [];

  function publish(frame) {
    if (!frame || typeof frame !== "object") return 0;
    let count = 0;
    for (const sub of subscribers) {
      if (sub.instanceId && String(frame.instanceId || "") !== sub.instanceId) continue;
      if (!sub.res.writableEnded && sub.res.write(`data: ${JSON.stringify(frame)}\n\n`)) count += 1;
    }
    return count;
  }

  function listen() {
    if (server) return Promise.resolve(address());
    server = http.createServer((req, res) => {
      const path = (req.url || "").split("?")[0];
      if (path === "/proactive" && req.method === "POST") {
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", () => {
          let payload = {};
          try { payload = JSON.parse(body || "{}"); } catch (_) { /* empty */ }
          sent.push(payload);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, sent: true, acked: true }));
        });
        return;
      }
      if (path === "/messages/subscribe" && req.method === "GET") {
        const query = (req.url || "").split("?")[1] || "";
        let instanceId = null;
        for (const pair of query.split("&")) {
          const [k, v = ""] = pair.split("=");
          if (k === "instanceId") { instanceId = decodeURIComponent(v); break; }
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        const sub = { res, instanceId };
        subscribers.add(sub);
        const remove = () => subscribers.delete(sub);
        req.on("close", remove);
        res.on("close", remove);
        res.write(`data: ${JSON.stringify({ type: "snapshot", count: pending.length })}\n\n`);
        for (const frame of pending) {
          if (!instanceId || String(frame.instanceId || "") === instanceId) {
            res.write(`data: ${JSON.stringify(frame)}\n\n`);
          }
        }
        return;
      }
      if (path === "/health" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, features: ["messages", "interactions", "proactive"] }));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    return new Promise((resolve, reject) => {
      server.on("error", reject);
      server.listen(port, "127.0.0.1", () => {
        port = server.address().port;
        resolve(address());
      });
    });
  }

  function address() {
    return { url: `http://127.0.0.1:${port}`, port };
  }

  function close() {
    return new Promise((resolve) => {
      for (const sub of subscribers) { if (!sub.res.writableEnded) sub.res.end(); }
      subscribers.clear();
      if (!server) return resolve();
      const current = server;
      server = null;
      current.close(resolve);
    });
  }

  return {
    listen,
    close,
    address,
    publish,
    setPending: (frames) => { pending = frames || []; },
    subscriberCount: () => subscribers.size,
    sent,
  };
}

export default { createFakeService };
