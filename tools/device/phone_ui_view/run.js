"use strict";

// phone_ui_view: read the phone app's current screen without changing it, or
// with node_id, the whole text of one node (the tree shortens long text).
import { requireDeviceUi, renderUi, renderText, uiMeta } from "../lib/render.js";

export default {
  async run(args = {}, exec = {}) {
    const ui = requireDeviceUi(exec);
    const nodeId = typeof args.node_id === "string" ? args.node_id.trim() : "";
    if (nodeId) {
      const params = { nodeId };
      if (Number.isInteger(args.max_chars) && args.max_chars > 0) params.maxChars = args.max_chars;
      const result = await ui.text(params);
      return {
        text: renderText(result),
        meta: { operation: "text", nodeId, length: result.length, truncated: !!result.truncated },
      };
    }
    const result = await ui.tree({});
    return {
      text: renderUi(result, { maxChars: args.max_chars }),
      meta: uiMeta({ operation: "view" }, result),
    };
  },
};
