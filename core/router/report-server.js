"use strict";

// Loopback MCP server for worker reports. It runs inside the router process,
// so a report is written to the same store without a cross-process write.
// Each Assignment gets a token; the token maps to that Assignment for the life
// of the run and is revoked when the run ends.

import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { WORKER_INSTRUCTION, buildWorkerPrompt } from "../../lib/worker-driver/instructions.js";

export const ROUTER_WORKER_INSTRUCTION = WORKER_INSTRUCTION;
export { buildWorkerPrompt };

// createReportServer starts a loopback HTTP MCP server and returns handles for
// token registration and shutdown. onReport receives (assignmentId, report).
export async function createReportServer({ onReport, logger = console } = {}) {
  const tokens = new Map();
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST") {
      res.writeHead(405).end("method not allowed");
      return;
    }
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const assignmentId = tokens.get(token);
    if (!assignmentId) {
      res.writeHead(401).end("unauthorized");
      return;
    }
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname !== "/mcp") {
      res.writeHead(404).end("not found");
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const mcp = new McpServer({ name: "router-worker-report", version: "0.1.0" });
    mcp.registerTool(
      "router_report",
      {
        description: "Submit the structured result of this assignment to the router.",
        inputSchema: {
          status: z.enum(["ready", "blocked", "failed", "dropped"]),
          summary: z.string().min(1),
        },
      },
      async ({ status, summary }) => {
        await onReport(assignmentId, { status, summary });
        return { content: [{ type: "text", text: "router_report accepted" }] };
      },
    );
    res.on("close", () => {
      transport.close().catch(() => {});
      mcp.close().catch(() => {});
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      logger.warn?.("[router-mcp] request failed:", err && err.message || err);
      if (!res.headersSent) res.writeHead(500).end("report request failed");
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    register(token, assignmentId) { tokens.set(token, assignmentId); },
    revoke(token) { tokens.delete(token); },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
