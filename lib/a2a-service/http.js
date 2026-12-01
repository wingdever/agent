"use strict";

// HTTP surface of the independent A2A service. Two directions:
//
//   POST /a2a/:instanceId               external client → service (public)
//   GET  /a2a/:instanceId/tasks/...      service → core (internal SSE/claim)
//
// The service owns Task state. Core never reaches in through a private port;
// it subscribes to the event stream and claims work with the internal token.
// docs/runtime/a2a-service.md §8.

import crypto from "node:crypto";
import http from "node:http";
import { A2AError, A2AConflict, A2A_ERROR } from "./protocol.js";

const MAX_BODY = 1024 * 1024;

function sendJson(res, status, value, headers = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "A2A-Version": "1.0",
    ...headers,
  });
  res.end(body);
}

function rpcError(res, id, code, message, data) {
  sendJson(res, 200, {
    jsonrpc: "2.0",
    id: id == null ? null : id,
    error: { code, message, ...(data === undefined || data === null ? {} : { data }) },
  });
}

function bearer(header) {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(String(header).trim());
  return match ? match[1] : null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("request body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  if (left.length !== right.length) return false;
  try { return crypto.timingSafeEqual(left, right); } catch (_) { return false; }
}

function queryParam(url, name) {
  const value = url.searchParams.get(name);
  return value == null ? null : value;
}

function sseFrame(res, event) {
  if (res.writableEnded || res.destroyed) return false;
  res.write(`id: ${event.seq}\n`);
  res.write(`event: ${event.type}\n`);
  res.write(`data: ${JSON.stringify(event)}\n\n`);
  return true;
}

/**
 * @param {Object} options
 * @param {import("./protocol.js").A2AProtocolService} options.service
 * @param {string|null} options.publicToken
 * @param {string|null} options.serviceToken
 */
export class A2AHttpServer {
  constructor({
    service,
    publicToken = null,
    serviceToken = null,
    host = "127.0.0.1",
    port = 8787,
    baseUrl = null,
    logger = console,
  } = {}) {
    if (!service) throw new TypeError("A2AHttpServer needs service");
    this.service = service;
    this.publicToken = publicToken || null;
    this.serviceToken = serviceToken || null;
    this.host = host;
    this.port = port;
    this.baseUrl = baseUrl || `http://${host}:${port}`;
    this.logger = logger;
    this.server = null;
  }

  async start() {
    if (this.server) return this.address();
    this.server = http.createServer((req, res) => {
      this._handle(req, res).catch((error) => {
        this.logger?.error?.("[a2a] request failed: " + ((error && error.stack) || error));
        if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
      });
    });
    // An SSE connection must not keep the process alive forever by itself;
    // the runtime owns shutdown.
    this.server.keepAliveTimeout = 5000;
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.port, this.host, () => {
        this.server.off("error", reject);
        resolve();
      });
    });
    const address = this.address();
    this.service.setBaseUrl(address.baseUrl);
    return address;
  }

  address() {
    const addr = this.server && this.server.address();
    const port = addr && typeof addr === "object" ? addr.port : this.port;
    if (this.port === 0 && port) this.baseUrl = `http://${this.host}:${port}`;
    return { host: this.host, port, url: this.baseUrl, baseUrl: this.baseUrl };
  }

  async stop() {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise((resolve) => server.close(resolve));
  }

  _internalAuthorized(req) {
    return Boolean(this.serviceToken) && safeEqual(req.headers["x-a2a-service-token"], this.serviceToken);
  }

  _requireInternal(req, res) {
    if (this._internalAuthorized(req)) return true;
    sendJson(res, 401, { error: "unauthorized" });
    return false;
  }

  _instanceMatches(id) {
    return String(id || "") === this.service.instance.id;
  }

  async _handle(req, res) {
    const url = new URL(req.url || "/", this.baseUrl || "http://localhost");
    const path = url.pathname;

    if (req.method === "GET" && (path === "/health" || path === "/a2a/health")) {
      return sendJson(res, 200, this.service.health());
    }

    const card = /^\/a2a\/([^/]+)\/agent-card\.json$/.exec(path);
    if (req.method === "GET" && (card || path === "/.well-known/agent-card.json")) {
      const instanceId = card ? decodeURIComponent(card[1]) : this.service.instance.id;
      if (!this._instanceMatches(instanceId)) return sendJson(res, 404, { error: "not found" });
      return sendJson(res, 200, this.service.agentCard({
        baseUrl: this.baseUrl,
        tokenRequired: Boolean(this.publicToken),
      }), { "cache-control": "no-store" });
    }

    const health = /^\/a2a\/([^/]+)\/health$/.exec(path);
    if (req.method === "GET" && health) {
      if (!this._instanceMatches(decodeURIComponent(health[1]))) return sendJson(res, 404, { error: "not found" });
      if (!this._requireInternal(req, res)) return;
      return sendJson(res, 200, this.service.health());
    }

    const subscribe = /^\/a2a\/([^/]+)\/tasks\/subscribe$/.exec(path);
    if (req.method === "GET" && subscribe) {
      if (!this._instanceMatches(decodeURIComponent(subscribe[1]))) return sendJson(res, 404, { error: "not found" });
      if (!this._requireInternal(req, res)) return;
      return this._subscribe(req, res, url);
    }

    const taskAction = /^\/a2a\/([^/]+)\/tasks\/([^/]+)\/(claim|heartbeat|result)$/.exec(path);
    if (req.method === "POST" && taskAction) {
      if (!this._instanceMatches(decodeURIComponent(taskAction[1]))) return sendJson(res, 404, { error: "not found" });
      if (!this._requireInternal(req, res)) return;
      const taskId = decodeURIComponent(taskAction[2]);
      const action = taskAction[3];
      let body;
      try { body = JSON.parse((await readBody(req)) || "{}"); } catch (_) {
        return sendJson(res, 400, { error: "bad json" });
      }
      return this._internalAction(res, action, taskId, body);
    }

    const rpc = /^\/a2a\/([^/]+)\/?$/.exec(path);
    if (rpc && req.method === "POST") {
      if (!this._instanceMatches(decodeURIComponent(rpc[1]))) return sendJson(res, 404, { error: "not found" });
      if (this.publicToken) {
        const provided = bearer(req.headers.authorization);
        if (!provided || !safeEqual(provided, this.publicToken)) {
          return sendJson(res, 401, { error: "unauthorized" }, { "www-authenticate": 'Bearer realm="a2a"' });
        }
      }
      return this._rpc(req, res);
    }

    if (req.method === "POST" || req.method === "GET") return sendJson(res, 404, { error: "not found" });
    return sendJson(res, 405, { error: "method not allowed" }, { allow: "GET, POST" });
  }

  _internalAction(res, action, taskId, body) {
    try {
      let result;
      if (action === "claim") {
        result = this.service.claim({ taskId, owner: body.owner || body.consumerId || "core", ttlMs: body.ttlMs || body.leaseTtlMs });
      } else if (action === "heartbeat") {
        result = this.service.heartbeat({ taskId, leaseToken: body.leaseToken, ttlMs: body.ttlMs || body.leaseTtlMs });
      } else {
        result = this.service.result({
          taskId,
          leaseToken: body.leaseToken,
          state: body.state || "COMPLETED",
          artifacts: body.artifacts || [],
          error: body.error || null,
        });
      }
      return sendJson(res, 200, result);
    } catch (error) {
      if (error instanceof A2AConflict) {
        return sendJson(res, 409, { error: "conflict", message: error.message, task: error.task || null });
      }
      if (error instanceof A2AError) {
        const status = error.code === A2A_ERROR.TASK_NOT_FOUND ? 404 : 400;
        return sendJson(res, status, { error: error.message, code: error.code });
      }
      this.logger?.error?.("[a2a] internal action failed: " + ((error && error.stack) || error));
      return sendJson(res, 500, { error: "internal error" });
    }
  }

  _subscribe(req, res, url) {
    let since = Number(queryParam(url, "since") || 0);
    if (!Number.isFinite(since) || since < 0) since = 0;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write("retry: 1000\n\n");

    let lastSent = since;
    let replaying = true;
    const pending = [];
    const send = (event) => {
      if (!event || Number(event.seq) <= lastSent) return;
      lastSent = Number(event.seq);
      sseFrame(res, event);
    };
    const off = this.service.taskStore.onEvent((event) => {
      if (replaying) pending.push(event);
      else send(event);
    });
    try {
      for (const event of this.service.taskStore.listEventsAfter(since)) send(event);
    } catch (error) {
      this.logger?.error?.("[a2a] event replay failed: " + ((error && error.message) || error));
    }
    replaying = false;
    pending.sort((a, b) => a.seq - b.seq).forEach(send);

    // Keep the stream alive through idle proxies. It is comment-only, so it
    // never fabricates a task event.
    const keepalive = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
    }, 15_000);
    if (typeof keepalive.unref === "function") keepalive.unref();

    const close = () => {
      clearInterval(keepalive);
      off();
      if (!res.writableEnded) res.end();
    };
    req.on("close", close);
    res.on("close", close);
    res.on("error", close);
  }

  async _rpc(req, res) {
    let raw;
    try { raw = await readBody(req); } catch (error) {
      return sendJson(res, error.status || 400, { error: error.message });
    }
    let body;
    try { body = JSON.parse(raw || "{}"); } catch (_) {
      return rpcError(res, null, -32700, "Parse error");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return rpcError(res, null, -32600, "Invalid Request");
    }
    if (body.jsonrpc !== "2.0" || typeof body.method !== "string") {
      return rpcError(res, body.id, -32600, "Invalid Request");
    }
    try {
      const result = await this._dispatch(body.method, body.params || {});
      return sendJson(res, 200, { jsonrpc: "2.0", id: body.id == null ? null : body.id, result });
    } catch (error) {
      if (error instanceof A2AError) return rpcError(res, body.id, error.code, error.message, error.data);
      if (error instanceof A2AConflict) return rpcError(res, body.id, A2A_ERROR.TASK_ALREADY_ACTIVE, error.message);
      this.logger?.error?.("[a2a] rpc failed: " + ((error && error.stack) || error));
      return rpcError(res, body.id, A2A_ERROR.INTERNAL, "Internal error");
    }
  }

  async _dispatch(method, params) {
    switch (method) {
      case "SendMessage":
      case "message/send":
        return this.service.sendMessage(params);
      case "GetTask":
      case "tasks/get":
        return this.service.getTask(params);
      case "ListTasks":
      case "tasks/list":
        return this.service.listTasks(params);
      case "CancelTask":
      case "tasks/cancel":
        return this.service.cancelTask(params);
      case "GetExtendedAgentCard":
      case "agent/getCard":
        return { agentCard: this.service.agentCard({ baseUrl: this.baseUrl, tokenRequired: Boolean(this.publicToken) }) };
      case "SendStreamingMessage":
      case "message/stream":
      case "SubscribeToTask":
      case "tasks/subscribe":
        throw new A2AError(A2A_ERROR.METHOD_NOT_FOUND, `${method} is not supported by this MVP`);
      default:
        throw new A2AError(A2A_ERROR.METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }
}

export default A2AHttpServer;
