"use strict";

// Compatibility wrapper for one-shot worker work. New bridge code uses
// openAcpSession directly so a Task can keep the ACP session alive across
// assignments; this wrapper opens, prompts once, and closes.

import { openAcpSession } from "./acp-session.js";

export async function runWorker({
  worker,
  cwd,
  prompt,
  signal,
  logger = console,
  timeoutMs = 30 * 60 * 1000,
} = {}) {
  const session = await openAcpSession({ worker, cwd, signal, logger, timeoutMs });
  try {
    return await session.prompt(prompt, { signal });
  } finally {
    await session.close();
  }
}

export default { runWorker };
