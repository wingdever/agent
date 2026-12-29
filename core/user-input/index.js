"use strict";

// Prepare the per-turn injected input. `deps` is { store, skills }.

import { resolveReferences } from "./user-references.js";
import { workspaceInstructions, WORKSPACE_INSTRUCTIONS_MARKER } from "./workspace-instructions.js";

async function prepareUserInput(deps, { text, cwd, references, sessionId, persist, skipWorkspaceInstructions }) {
  const refs = [];
  const store = deps && deps.store;
  // One persistent baseline per session: once it is in the visible surface,
  // later turns must not inject it again.
  if (!skipWorkspaceInstructions && persist && store && sessionId != null) {
    try {
      const surface = await store.run("session.surface", { session_id: sessionId });
      const hasBaseline = ((surface && surface.nodes) || []).some(
        (node) => node && node.message && typeof node.message.content === "string" &&
          node.message.content.includes(WORKSPACE_INSTRUCTIONS_MARKER),
      );
      if (!hasBaseline) {
        const baseline = workspaceInstructions(cwd);
        if (baseline) refs.push({ role: "user", content: baseline.content });
      }
    } catch (e) {
      console.error("[core] workspace instructions failed:", e.message);
    }
  }
  if (Array.isArray(references) && references.length && persist && store) {
    try {
      const refBlock = await resolveReferences(deps, references, sessionId, cwd);
      if (refBlock) refs.push({ role: "user", content: refBlock });
    } catch (e) {
      console.error("[core] resolve references failed:", e.message);
    }
  }
  return { refs };
}

const __exports = { prepareUserInput };
export { prepareUserInput };
export default __exports;
