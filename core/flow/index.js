"use strict";

// Flow subdomain: user-edited node graphs, executed by the local backend.
//
// This is a separate layer from the workflow tool. A workflow is a script the
// MODEL writes for one task; a flow is a graph the USER edits and keeps. They
// share capabilities (the model service, the tool executor) but neither calls
// the other, and no flow run touches an Agent instance: nodes get a narrow
// context built here (one model call, one tool call) and nothing else.
//
// See docs/flow/flow.md for the data model and the execution model.

import crypto from "crypto";
import path from "path";
import { validateFlow } from "./validate.js";
import { executeFlow } from "./execute.js";
import { describeNodeTypes } from "./nodes.js";
import { PROJECT_ROOT } from "./../../lib/paths/index.js";

/** Default ceiling on agent-free model output for a flow node. */
const DEFAULT_MAX_TOKENS = 4096;

/**
 * @param {object} deps
 * @param {object} deps.store storage service
 * @param {object} deps.model model service (ModelService)
 * @param {object} deps.config core config service
 * @param {object} deps.tools ToolService
 * @param {Function} deps.runTool the tool executor's runTool(tool, args, exec)
 * @param {object} [deps.capabilities] runtime slot handles exposed to tools
 * @param {object} [deps.browser] browser service for browser_* tools
 * @param {object} [deps.lsp] LSP service for precise navigation
 */
function createFlowService({ store, model, config, tools, runTool, capabilities = null, browser = null, lsp = null }) {
  const active = new Map(); // runId -> AbortController

  function resolveTarget(data) {
    const target = config.resolveTarget({
      provider: data && data.provider,
      model: data && data.model,
    });
    return target;
  }

  async function ensureFlowWorkspace(cwd) {
    const rows = await store.run("workspace.list");
    const existing = (rows || []).find((row) => row.folder_path === cwd);
    if (existing) return existing.id;
    const row = await store.run("workspace.create", {
      folder_path: cwd,
      folder_name: path.basename(cwd) || cwd,
    });
    return row.id;
  }

  // A flow run gets its own hidden session whose message chain carries the
  // prompt prefix forward across llm nodes for cached-prefix reuse.
  async function createFlowSession(flow) {
    const cwd = flow.definition && flow.definition.workdir
      ? path.resolve(PROJECT_ROOT, flow.definition.workdir)
      : PROJECT_ROOT;
    const workspaceId = await ensureFlowWorkspace(cwd);
    const row = await store.run("session.create", {
      workspace_id: workspaceId,
      kind: "flow",
      name: `flow-${flow.name || flow.id}`,
      description: "Hidden message chain for flow prompt-prefix sharing",
      activity: "flow",
    });
    return Number(row.id);
  }

  // Assistant tool_calls are stored inside the message row's content so the
  // hidden flow chain stays append-only without touching the shared schema.
  const TOOL_CALL_PREFIX = "\u0000flow_tool_calls\u0000";

  function encodeChainMessage(message) {
    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : null;
    const content = message.content == null ? "" : String(message.content);
    return {
      role: String(message.role || "assistant"),
      content: toolCalls && toolCalls.length
        ? TOOL_CALL_PREFIX + JSON.stringify({ content, tool_calls: toolCalls })
        : content,
      tool_call_id: message.tool_call_id == null ? null : String(message.tool_call_id),
    };
  }

  function decodeChainMessage(row) {
    const message = { role: row.role, content: row.content };
    if (typeof row.content === "string" && row.content.startsWith(TOOL_CALL_PREFIX)) {
      try {
        const payload = JSON.parse(row.content.slice(TOOL_CALL_PREFIX.length));
        message.content = payload.content;
        message.tool_calls = payload.tool_calls;
      } catch (_) { /* keep raw content */ }
    }
    if (row.tool_call_id) message.tool_call_id = row.tool_call_id;
    return message;
  }

  function createChain(sessionId) {
    return {
      async history() {
        const rows = await store.run("message.chain", { session_id: sessionId });
        return (rows || [])
          .map(decodeChainMessage)
          .filter((message) => message.content != null);
      },
      async append(message) {
        const encoded = encodeChainMessage(message);
        const params = {
          session_id: sessionId,
          role: encoded.role,
          content: encoded.content,
          source: "flow",
        };
        if (encoded.tool_call_id) params.tool_call_id = encoded.tool_call_id;
        await store.run("message.add", params);
      },
    };
  }

  function nodeContext(flow, runId, chain) {
    const workdir = flow.definition && flow.definition.workdir
      ? path.resolve(PROJECT_ROOT, flow.definition.workdir)
      : PROJECT_ROOT;
    const invokeModel = ({ messages, target, maxTokens, toolDefs }) => model.stream({
      messages,
      toolDefs: toolDefs || [],
      model: target.model,
      baseUrl: target.baseUrl,
      apiKey: target.apiKey,
      effort: null,
      onEvent: () => {},
      sessionId: null,
      stream: false,
      maxTokens: maxTokens != null ? maxTokens : DEFAULT_MAX_TOKENS,
    });
    return {
      cwd: workdir,
      resolveTarget,
      appendChain: (message) => (chain ? chain.append(message) : Promise.resolve()),
      stream: async ({ messages, target, maxTokens, toolDefs }) => {
        const fullMessages = chain ? (await chain.history()).concat(messages) : messages;
        if (chain) {
          for (const message of messages) await chain.append(message);
        }
        const response = await invokeModel({ messages: fullMessages, target, maxTokens, toolDefs });
        if (chain) {
          await chain.append({
            role: "assistant",
            content: response.content,
            tool_calls: response.tool_calls,
          });
        }
        return response;
      },
      // Background branches never read or write the foreground message chain.
      backgroundStream: invokeModel,
      tools,
      runTool: (tool, args) => runTool(tool, args, {
        // A flow run belongs to no session and no turn: tools that need a
        // session id (fs-observe bookkeeping) degrade to null, and capabilities
        // the executor does not provide are simply absent.
        cwd: workdir,
        sessionId: null,
        callId: `flow-${runId}-${crypto.randomUUID().slice(0, 8)}`,
        isPlanMode: () => false,
        store,
        capabilities,
        browser,
        lsp,
      }),
    };
  }

  /**
   * Save a flow definition (validate first; store verbatim).
   * @returns {{ ok: boolean, violations?: string[], flow?: object }}
   */
  async function save({ id, name, description, definition }) {
    const checked = validateFlow(definition);
    if (!checked.ok) return { ok: false, violations: checked.violations };
    const text = JSON.stringify(checked.definition);
    const row = id == null
      ? await store.run("flow.create", { name: name || "untitled", description: description || "", definition: text })
      : await store.run("flow.update", { id, name: name || "untitled", description: description || "", definition: text });
    return { ok: true, flow: row };
  }

  // Background branches get their own run row and never pass an event sink to
  // executeFlow, so the caller's stream sees only the foreground answer.
  function launchBackground(flowId, backgroundWork, sessionId) {
    const controller = new AbortController();
    void (async () => {
      const row = await store.run("flowRun.create", {
        flow_id: flowId,
        session_id: sessionId,
        input: JSON.stringify(backgroundWork.input === undefined ? null : backgroundWork.input),
      });
      const bgRunId = Number(row.id);
      active.set(bgRunId, controller);
      try {
        const bgResult = await backgroundWork.execute(controller.signal);
        for (const record of bgResult.nodes) {
          await store.run("flowNodeRun.add", {
            run_id: bgRunId,
            node_id: record.nodeId,
            node_type: record.nodeType,
            seq: record.seq,
            status: record.status,
            input: JSON.stringify(record.input === undefined ? null : record.input),
            output: JSON.stringify(record.output === undefined ? null : record.output),
            error: record.error,
          });
        }
        await store.run("flowRun.finish", {
          id: bgRunId,
          status: bgResult.status,
          output: JSON.stringify(bgResult.output === undefined ? null : bgResult.output),
          error: bgResult.error || null,
        });
      } catch (error) {
        const message = (error && error.message) || String(error);
        await store.run("flowRun.finish", { id: bgRunId, status: "failed", output: null, error: message }).catch(() => {});
      } finally {
        active.delete(bgRunId);
      }
    })().catch(() => {});
  }

  /**
   * Execute the foreground of one saved flow. Background branches, if any,
   * continue in a separate silent run after this promise resolves.
   * @returns {Promise<{ status, output?, error?, runId }>}
   */
  async function run({ flowId, input, onEvent = () => {} }) {
    const flowRow = await store.run("flow.get", { id: flowId });
    if (!flowRow) throw new Error("flow not found: " + flowId);
    let definition;
    try {
      definition = JSON.parse(flowRow.definition);
    } catch (error) {
      throw new Error("flow definition is not valid JSON: " + error.message);
    }
    const checked = validateFlow(definition);
    if (!checked.ok) throw new Error("flow is invalid: " + checked.violations.join("; "));

    const flow = { id: flowRow.id, name: flowRow.name, definition: checked.definition };
    const sessionId = await createFlowSession(flow);
    const runRow = await store.run("flowRun.create", {
      flow_id: flowRow.id,
      session_id: sessionId,
      input: JSON.stringify(input === undefined ? null : input),
    });
    const runId = runRow.id;
    const controller = new AbortController();
    active.set(runId, controller);
    const chain = createChain(sessionId);
    const emit = (event) => {
      try {
        onEvent({ ...event, runId });
      } catch (_) { /* advisory */ }
    };

    try {
      const result = await executeFlow({
        definition: checked.definition,
        input: input === undefined ? null : input,
        ctx: nodeContext(flow, runId, chain),
        onEvent: emit,
        signal: controller.signal,
      });
      for (const record of result.nodes) {
        await store.run("flowNodeRun.add", {
          run_id: runId,
          node_id: record.nodeId,
          node_type: record.nodeType,
          seq: record.seq,
          status: record.status,
          input: JSON.stringify(record.input === undefined ? null : record.input),
          output: JSON.stringify(record.output === undefined ? null : record.output),
          error: record.error,
        });
      }
      await store.run("flowRun.finish", {
        id: runId,
        status: result.status,
        output: JSON.stringify(result.output === undefined ? null : result.output),
        error: result.error || null,
      });
      onEvent({ type: "flow-run-end", runId, status: result.status, output: result.output === undefined ? null : result.output, error: result.error });
      if (result.backgroundWork && result.status === "succeeded") {
        launchBackground(flowRow.id, result.backgroundWork, sessionId);
      }
      return { runId, status: result.status, output: result.output, error: result.error };
    } catch (error) {
      const message = (error && error.message) || String(error);
      await store.run("flowRun.finish", { id: runId, status: "failed", output: null, error: message }).catch(() => {});
      onEvent({ type: "flow-run-end", runId, status: "failed", error: message });
      throw error;
    } finally {
      // The model and tool calls cannot be interrupted mid-flight; cancellation
      // lands between nodes, where the executor re-checks the signal.
      active.delete(runId);
    }
  }

  /** Cancel an in-flight run. Idempotent; unknown ids are a no-op. */
  function cancel(runId) {
    const controller = active.get(Number(runId));
    if (!controller) return false;
    controller.abort();
    return true;
  }

  return {
    save,
    run,
    cancel,
    list: () => store.run("flow.list"),
    get: (id) => store.run("flow.get", { id }),
    remove: (id) => store.run("flow.delete", { id }),
    listRuns: (flowId) => store.run("flowRun.list", { flow_id: flowId }),
    getRun: (id) => store.run("flowRun.get", { id }),
    listNodeRuns: (runId) => store.run("flowNodeRun.list", { run_id: runId }),
    nodeTypes: describeNodeTypes,
    validate: validateFlow,
  };
}

const __exports = { createFlowService, DEFAULT_MAX_TOKENS };
export { createFlowService, DEFAULT_MAX_TOKENS };
export default __exports;
