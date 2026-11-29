"use strict";

// Project an ACP session/update into a compact progress fact for the router
// UI. Only facts that help a human judge a running worker are kept: the text a
// worker writes, its reasoning, and tool calls with their state. Unknown ACP
// extensions (the _meta fields, team updates, config changes) are ignored.

export function projectUpdate(update) {
  if (!update || typeof update !== "object") return null;
  const kind = update.sessionUpdate || update.update;
  if (kind === "agent_message_chunk") {
    const content = update.content;
    if (content && content.type === "text" && typeof content.text === "string") {
      return { kind: "text", text: content.text };
    }
    return null;
  }
  if (kind === "agent_thought_chunk") {
    const content = update.content;
    if (content && content.type === "text" && typeof content.text === "string") {
      return { kind: "reasoning", text: content.text };
    }
    return null;
  }
  if (kind === "tool_call") {
    return {
      kind: "tool_call",
      toolCallId: update.toolCallId || null,
      name: update.name || "",
      status: "pending",
    };
  }
  if (kind === "tool_call_update") {
    return {
      kind: "tool_call",
      toolCallId: update.toolCallId || null,
      name: update.name || "",
      status: update.status || "in_progress",
    };
  }
  return null;
}

export default { projectUpdate };
