"use strict";

// Project a stored message into the Chat Completions request shape. Pure
// function shared by context projection and compaction's shadow surface; it
// must not learn turn/session semantics.

export function cleanMessage(message) {
  const clean = { role: message.role, content: message.content };
  if (Array.isArray(message.tool_calls) && message.tool_calls.length) clean.tool_calls = message.tool_calls;
  if (message.tool_call_id) clean.tool_call_id = message.tool_call_id;
  return clean;
}

const __exports = { cleanMessage };
export default __exports;
