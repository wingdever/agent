"use strict";

// A persistent ACP session for human↔worker conversation. The child process
// stays alive across multiple prompts until close(). Each sessionUpdate is
// projected to a chat fact and handed to onUpdate. No MCP server is mounted.

import { openAcpSession } from "./acp-session.js";
import { projectUpdate } from "../worker-driver/progress.js";

export async function openChatSession({
  worker,
  cwd,
  onUpdate = null,
  logger = console,
  timeoutMs = 30 * 60 * 1000,
} = {}) {
  const session = await openAcpSession({
    worker,
    cwd,
    logger,
    timeoutMs,
    onUpdate: (update) => {
      if (typeof onUpdate !== "function") return;
      const fact = projectUpdate(update);
      if (fact) onUpdate(fact);
    },
  });

  async function prompt(text, { signal = null } = {}) {
    const result = await session.prompt(text, { signal });
    return { stopReason: result.stopReason };
  }

  return { sessionId: session.sessionId, prompt, close: session.close };
}

export default { openChatSession };
