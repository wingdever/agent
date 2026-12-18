"use strict";

// phone_ui_act: one semantic action on the phone app, then the settled screen.
import { requireDeviceUi, renderUi, uiMeta } from "../lib/render.js";

const WAIT_MAX_MS = 60000;

export default {
  async run(args = {}, exec = {}) {
    const ui = requireDeviceUi(exec);
    const nodeId = typeof args.node_id === "string" ? args.node_id.trim() : "";
    const action = typeof args.action === "string" ? args.action.trim() : "";
    if (!nodeId) throw new Error("node_id is required");
    if (!action) throw new Error("action is required");
    const params = { nodeId, action };
    if (args.value !== undefined && args.value !== null) params.value = String(args.value);
    if (Number.isInteger(args.wait_ms)) params.waitMs = Math.min(Math.max(args.wait_ms, 0), WAIT_MAX_MS);
    const result = await ui.act(params);
    const settled = result.settled !== false;
    const done = `DONE: ${action} on ${nodeId}` +
      (settled ? "" : " — screen was still changing when the wait ended; view again later");
    return {
      text: renderUi(result, { maxChars: args.max_chars, head: [done] }),
      meta: uiMeta({ operation: "act", nodeId, action, settled }, result),
    };
  },
};
