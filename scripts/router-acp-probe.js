#!/usr/bin/env node
/**
 * Minimal connectivity probe for the router/worker protocol pair.
 *
 * Brings up a loopback MCP server exposing `router_report`, launches a
 * CodeBuddy worker over ACP with the server mounted through session/new, and
 * drives one turn that asks the worker to submit a report. The probe prints
 * whether both protocol legs work and exits non-zero on failure.
 */

import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { Readable, Writable } from "node:stream";
import {
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
} from "@agentclientprotocol/sdk";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const token = randomBytes(16).toString("hex");
let received = null;
let settleReport;
const reportPromise = new Promise((resolve) => { settleReport = resolve; });

function createMcpServer() {
  const server = new McpServer({ name: "router-probe", version: "0.0.1" });
  server.registerTool(
    "router_report",
    {
      description: "Submit the structured result of this assignment to the router.",
      inputSchema: {
        status: z.enum(["ready", "blocked", "failed", "dropped"]),
        summary: z.string().min(1),
      },
    },
    async ({ status, summary }) => {
      received = { status, summary };
      settleReport(received);
      return { content: [{ type: "text", text: "router_report accepted" }] };
    },
  );
  return server;
}

async function startMcpHttp() {
  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end("unauthorized");
      return;
    }
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname !== "/mcp") {
      res.writeHead(404).end("not found");
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const mcp = createMcpServer();
    res.on("close", () => {
      transport.close().catch(() => {});
      mcp.close().catch(() => {});
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      if (!res.headersSent) res.writeHead(500).end(String(err));
      else process.stderr.write(`[mcp] request error: ${err}\n`);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return { server, port, url: `http://127.0.0.1:${port}/mcp` };
}

async function main() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "router-acp-probe-"));
  const mcp = await startMcpHttp();
  let child;

  const cleanup = async () => {
    if (child && !child.killed) child.kill("SIGTERM");
    await new Promise((resolve) => mcp.server.close(resolve));
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  };

  try {
    child = spawn(
      "codebuddy",
      ["--acp", "--permission-mode", "bypassPermissions"],
      { cwd: scratch, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env } },
    );
    child.stderr.on("data", (chunk) => process.stderr.write(`[codebuddy] ${chunk}`));

    const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout));
    const chunks = [];
    const connection = new ClientSideConnection(
      () => ({
        requestPermission: async (params) => {
          const options = params.options || [];
          const option = options.find((o) => o.kind === "allow_once") || options[0];
          if (!option) return { outcome: { outcome: "cancelled" } };
          return { outcome: { outcome: "selected", optionId: option.optionId } };
        },
        sessionUpdate: async (params) => {
          const update = params.update || params;
          if (update.sessionUpdate === "agent_message_chunk" && update.content?.type === "text") {
            chunks.push(update.content.text);
          }
        },
      }),
      stream,
    );

    const init = await connection.initialize({
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: "router-probe", version: "0.0.1" },
      capabilities: {},
    });
    process.stderr.write(`[acp] initialized protocol ${init.protocolVersion}\n`);

    const session = await connection.newSession({
      cwd: scratch,
      mcpServers: [
        {
          type: "http",
          name: "router",
          url: mcp.url,
          headers: [{ name: "Authorization", value: `Bearer ${token}` }],
        },
      ],
    });
    process.stderr.write(`[acp] session ${session.sessionId}\n`);

    const prompt = [
      "You are a worker completing one assignment.",
      "Call the router_report tool exactly once with status=ready and a short summary.",
      "Do not perform any file or shell operations. Stop after the tool call.",
    ].join("\n");
    const result = await connection.prompt({
      sessionId: session.sessionId,
      prompt: [{ type: "text", text: prompt }],
    });

    const report = await Promise.race([
      reportPromise,
      new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    const ok = Boolean(report) && report.status === "ready";
    process.stdout.write(JSON.stringify({
      ok,
      mcpUrl: mcp.url,
      report,
      acpStopReason: result.stopReason,
      agentTail: chunks.join("").slice(-500),
    }, null, 2) + "\n");
    process.exitCode = ok ? 0 : 1;
  } catch (err) {
    process.stderr.write(`[probe] failed: ${err.stack || err}\n`);
    process.exitCode = 1;
  } finally {
    await cleanup();
  }
}

main();
