"use strict";

// Standalone HTTP surface for the kb-answer flow.
//
// It is a feature of its own: its config lives in user/kb-service.json,
// independent of user/settings.json and with no hardcoded deployment defaults
// in core. Requests are served one at a time so background writebacks never
// race on the same kb-tree files or index rebuild.

import fs from "fs";
import http from "http";
import path from "path";
import { PROJECT_ROOT } from "./../../lib/paths/index.js";

const KB_SERVICE_CONFIG_FILE = path.join(PROJECT_ROOT, "user", "kb-service.json");
const KB_FLOW_NAME = "kb-answer";
const REQUIRED_FIELDS = ["enabled", "host", "port", "queueLimit", "queueWaitMs", "requestTimeoutMs"];
const MAX_BODY_BYTES = 64 * 1024;
const ENDPOINT_PATH = "/v1/kb-answer";
const TRACE_PATH = /^\/v1\/kb-answer\/runs\/(\d+)$/;

function parseJsonOrNull(text) {
  if (text == null) return null;
  try { return JSON.parse(text); } catch (_) { return text; }
}

const KB_SERVICE_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>KB Answer</title>
<style>
  body { margin: 0; padding: 32px 16px; background: #f6f7f9; color: #1f2328; font: 15px/1.6 system-ui, -apple-system, sans-serif; }
  main { max-width: 760px; margin: 0 auto; }
  h1 { font-size: 22px; margin: 0 0 20px; }
  h2 { font-size: 14px; color: #57606a; font-weight: 600; margin: 20px 0 8px; }
  textarea { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #d0d7de; border-radius: 6px; font: inherit; resize: vertical; background: #fff; }
  textarea:focus { outline: 2px solid #0969da55; border-color: #0969da; }
  .row { display: flex; align-items: center; gap: 12px; margin-top: 10px; }
  button { padding: 8px 16px; border: 1px solid #1f883d; border-radius: 6px; background: #1f883d; color: #fff; font: inherit; cursor: pointer; }
  button:disabled { opacity: .6; cursor: default; }
  .followup { border-color: #d0d7de; background: #fff; color: #0969da; margin: 0 8px 8px 0; }
  .status, .meta { font-size: 12px; color: #57606a; }
  .error { margin-top: 16px; padding: 10px 12px; border: 1px solid #ffcecb; border-radius: 6px; background: #ffebe9; color: #cf222e; }
  .card { margin-top: 20px; padding: 16px 20px; border: 1px solid #d0d7de; border-radius: 8px; background: #fff; }
  #answer { white-space: pre-wrap; }
  #points { margin: 0; padding-left: 20px; }
  details.trace { margin-top: 16px; border-top: 1px solid #d0d7de; padding-top: 12px; }
  details.trace summary { cursor: pointer; color: #57606a; font-size: 13px; }
  .step { padding: 6px 0; border-bottom: 1px solid #eaeef2; font-size: 13px; }
  .step:last-child { border-bottom: 0; }
  .step pre { margin: 6px 0 0; padding: 8px; background: #f6f8fa; border-radius: 4px; overflow: auto; font-size: 12px; }
  .badge { display: inline-block; margin-right: 8px; padding: 0 6px; border-radius: 4px; background: #eaeef2; color: #57606a; font-size: 11px; }
</style>
</head>
<body>
<main>
  <h1>知识库问答</h1>
  <form id="ask">
    <textarea id="q" rows="3" placeholder="输入你的问题…" required></textarea>
    <div class="row">
      <button id="submit" type="submit">提问</button>
      <span id="status" class="status"></span>
    </div>
  </form>
  <section id="error" class="error" hidden></section>
  <section id="result" class="card" hidden>
    <div id="meta" class="meta"></div>
    <article id="answer"></article>
    <div id="points-block" hidden><h2>涉及知识点</h2><ul id="points"></ul></div>
    <div id="followups-block" hidden><h2>继续追问</h2><div id="followups"></div></div>
    <details class="trace" id="trace"><summary>运作流程</summary><div id="trace-body"></div></details>
  </section>
</main>
<script>
(function () {
  var form = document.getElementById("ask");
  var input = document.getElementById("q");
  var submit = document.getElementById("submit");
  var status = document.getElementById("status");
  var error = document.getElementById("error");
  var result = document.getElementById("result");
  var meta = document.getElementById("meta");
  var answer = document.getElementById("answer");
  var pointsBlock = document.getElementById("points-block");
  var points = document.getElementById("points");
  var followupsBlock = document.getElementById("followups-block");
  var followups = document.getElementById("followups");
  var traceBody = document.getElementById("trace-body");

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  async function loadTrace(runId) {
    clear(traceBody);
    if (runId == null) return;
    try {
      var res = await fetch("/v1/kb-answer/runs/" + encodeURIComponent(runId));
      var data = await res.json();
      if (!res.ok) throw new Error(String(data.error || ("HTTP " + res.status)));
      (data.nodes || []).forEach(function (step) {
        var row = document.createElement("div");
        row.className = "step";
        var badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = step.status;
        row.appendChild(badge);
        row.appendChild(document.createTextNode(step.seq + ". " + step.nodeId + " (" + step.nodeType + ")"));
        if (step.error) {
          var err = document.createElement("div");
          err.className = "error";
          err.textContent = step.error;
          row.appendChild(err);
        }
        var more = document.createElement("details");
        var summary = document.createElement("summary");
        summary.textContent = "输入输出";
        more.appendChild(summary);
        ["input", "output"].forEach(function (key) {
          if (step[key] == null) return;
          var pre = document.createElement("pre");
          pre.textContent = key + ": " + JSON.stringify(step[key], null, 2);
          more.appendChild(pre);
        });
        row.appendChild(more);
        traceBody.appendChild(row);
      });
    } catch (e) {
      traceBody.textContent = "运作流程加载失败: " + String((e && e.message) || e);
    }
  }

  async function ask(q) {
    submit.disabled = true;
    status.textContent = "检索与回答中…";
    error.hidden = true;
    try {
      var res = await fetch("/v1/kb-answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q: q })
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(String(data.error || ("HTTP " + res.status)));
      result.hidden = false;
      meta.textContent = "runId: " + data.runId;
      answer.textContent = String(data.answer || "");

      clear(points);
      var used = Array.isArray(data.usedPoints) ? data.usedPoints : [];
      used.forEach(function (p) {
        var li = document.createElement("li");
        li.textContent = String(p);
        points.appendChild(li);
      });
      pointsBlock.hidden = used.length === 0;

      clear(followups);
      var next = Array.isArray(data.followUps) ? data.followUps : [];
      next.forEach(function (f) {
        var text = String(f);
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "followup";
        btn.textContent = text;
        btn.addEventListener("click", function () {
          input.value = text;
          ask(text);
        });
        followups.appendChild(btn);
      });
      followupsBlock.hidden = next.length === 0;
      loadTrace(data.runId);
    } catch (e) {
      error.textContent = String((e && e.message) || e);
      error.hidden = false;
    } finally {
      submit.disabled = false;
      status.textContent = "";
    }
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var q = input.value.trim();
    if (q) ask(q);
  });
})();
</script>
</body>
</html>`;

function serviceError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function validateKbServiceConfig(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("kb-service: config object is required");
  }
  for (const key of REQUIRED_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(config, key)) {
      throw new Error(`kb-service: missing config field "${key}"`);
    }
  }
  if (typeof config.enabled !== "boolean") throw new Error('kb-service: "enabled" must be a boolean');
  if (typeof config.host !== "string" || !config.host.trim()) throw new Error('kb-service: "host" must be a non-empty string');
  const port = Number(config.port);
  const queueLimit = Number(config.queueLimit);
  const queueWaitMs = Number(config.queueWaitMs);
  const requestTimeoutMs = Number(config.requestTimeoutMs);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('kb-service: "port" must be an integer in 0..65535');
  if (!Number.isInteger(queueLimit) || queueLimit < 0) throw new Error('kb-service: "queueLimit" must be a non-negative integer');
  if (!Number.isFinite(queueWaitMs) || queueWaitMs < 0) throw new Error('kb-service: "queueWaitMs" must be a non-negative number');
  if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0) throw new Error('kb-service: "requestTimeoutMs" must be a positive number');
  return {
    enabled: config.enabled,
    host: config.host.trim(),
    port,
    queueLimit,
    queueWaitMs,
    requestTimeoutMs,
  };
}

function readKbServiceConfig(file = KB_SERVICE_CONFIG_FILE) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`kb-service: cannot read config ${file} — ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`kb-service: invalid config JSON in ${file} — ${error.message}`);
  }
  return validateKbServiceConfig(parsed);
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(body);
}

function createQueue(config) {
  const waiters = [];
  let running = false;
  let closed = false;

  async function drain() {
    if (running || closed) return;
    const entry = waiters.shift();
    if (!entry) return;
    if (entry.settled) { drain(); return; }
    clearTimeout(entry.timer);
    running = true;
    try {
      await entry.exec({
        respond: (value) => {
          if (entry.settled) return;
          entry.settled = true;
          entry.resolve(value);
        },
        fail: (error) => {
          if (entry.settled) return;
          entry.settled = true;
          entry.reject(error);
        },
      });
    } catch (error) {
      if (!entry.settled) {
        entry.settled = true;
        entry.reject(error);
      }
    } finally {
      running = false;
      drain();
    }
  }

  function enqueue(exec) {
    if (closed) return Promise.reject(serviceError(503, "service is shutting down"));
    if (waiters.length >= config.queueLimit) {
      return Promise.reject(serviceError(429, "queue is full"));
    }
    return new Promise((resolve, reject) => {
      const entry = { exec, resolve, reject, settled: false, timer: null };
      entry.timer = setTimeout(() => {
        if (entry.settled) return;
        entry.settled = true;
        const idx = waiters.indexOf(entry);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(serviceError(429, "queue wait timed out"));
      }, config.queueWaitMs);
      waiters.push(entry);
      drain();
    });
  }

  function close() {
    closed = true;
    for (const entry of waiters.splice(0)) {
      if (entry.settled) continue;
      entry.settled = true;
      clearTimeout(entry.timer);
      entry.reject(serviceError(503, "service is shutting down"));
    }
  }

  return { enqueue, close, size: () => waiters.length, isRunning: () => running };
}

async function startKbService({ core, config }) {
  const settings = validateKbServiceConfig(config);
  if (!core || !core.flow) throw new Error("kb-service: core.flow is required");
  const flows = await core.flow.list();
  const flowRow = (flows || []).find((row) => row.name === KB_FLOW_NAME);
  if (!flowRow) throw new Error(`kb-service: flow "${KB_FLOW_NAME}" not found`);

  const queue = createQueue(settings);

  async function runOne(q, { respond, fail }) {
    const ref = { runId: null };
    const timer = setTimeout(() => {
      if (ref.runId != null) core.flow.cancel(ref.runId);
      fail(serviceError(504, "request timed out"));
    }, settings.requestTimeoutMs);
    let result;
    try {
      result = await core.flow.run({
        flowId: flowRow.id,
        input: { q },
        onEvent: (event) => {
          if (event && event.runId != null) ref.runId = Number(event.runId);
        },
      });
    } finally {
      // Hold the serial slot until the flow actually settles, even after a
      // client-visible timeout, so two writebacks cannot interleave.
      clearTimeout(timer);
    }
    if (result.status !== "succeeded") {
      fail(serviceError(500, result.error || "flow run " + result.status));
      return;
    }
    const output = result.output && typeof result.output === "object" ? result.output : {};
    respond({
      answer: typeof output.answer === "string" ? output.answer : "",
      followUps: Array.isArray(output.followUps) ? output.followUps : [],
      usedPoints: Array.isArray(output.usedPoints) ? output.usedPoints : [],
      runId: result.runId,
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "GET" && req.url === "/healthz") {
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(KB_SERVICE_PAGE);
      }
      const trace = req.method === "GET" && TRACE_PATH.exec(req.url);
      if (trace) {
        const runId = Number(trace[1]);
        const run = await core.flow.getRun(runId);
        if (!run || Number(run.flow_id) !== Number(flowRow.id)) {
          return sendJson(res, 404, { error: "run not found" });
        }
        const nodes = await core.flow.listNodeRuns(runId);
        return sendJson(res, 200, {
          runId,
          status: run.status,
          nodes: (nodes || []).map((node) => ({
            nodeId: node.node_id,
            nodeType: node.node_type,
            seq: Number(node.seq),
            status: node.status,
            input: parseJsonOrNull(node.input),
            output: parseJsonOrNull(node.output),
            error: node.error || null,
          })),
        });
      }
      if (req.method !== "POST" || req.url !== ENDPOINT_PATH) {
        return sendJson(res, 404, { error: "not found" });
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
          return sendJson(res, 413, { error: "body too large" });
        }
      }
      let payload;
      try { payload = JSON.parse(body || "{}"); } catch (_) {
        return sendJson(res, 400, { error: "bad json" });
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return sendJson(res, 400, { error: "body must be a JSON object" });
      }
      const q = payload.q;
      if (typeof q !== "string" || !q.trim()) {
        return sendJson(res, 400, { error: '"q" is required' });
      }
      const result = await queue.enqueue(({ respond, fail }) => runOne(q.trim(), { respond, fail }));
      return sendJson(res, 200, result);
    } catch (error) {
      const status = error && typeof error.status === "number" ? error.status : 500;
      return sendJson(res, status, { error: String((error && error.message) || error) });
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(settings.port, settings.host, () => {
      server.removeListener("error", reject);
      const addr = server.address();
      resolve({
        port: typeof addr === "object" && addr ? addr.port : settings.port,
        queue,
        close: async () => {
          queue.close();
          await new Promise((done) => {
            server.close(done);
            if (server.closeAllConnections) server.closeAllConnections();
          });
        },
      });
    });
  });
}

const __exports = {
  KB_SERVICE_CONFIG_FILE,
  KB_FLOW_NAME,
  readKbServiceConfig,
  validateKbServiceConfig,
  startKbService,
};
export {
  KB_SERVICE_CONFIG_FILE,
  KB_FLOW_NAME,
  readKbServiceConfig,
  validateKbServiceConfig,
  startKbService,
};
export default __exports;
