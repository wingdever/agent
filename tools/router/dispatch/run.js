"use strict";

// Fire-and-forget dispatch to an external worker. The structured report is
// delivered to the calling session by core/router/runtime.js as a follow-up
// input; this call never waits for the worker to finish.

async function run(args, exec) {
  const { prompt, description, cwd, workspace_id, instance } = args || {};
  const grant = exec && exec.capabilities && exec.capabilities["router.dispatch"];
  if (!grant || typeof grant.dispatch !== "function") {
    return { text: "Error: router dispatch is unavailable in this context", isError: true };
  }
  const started = await grant.dispatch({ prompt, description, cwd, workspace_id, instance });
  return `started ${started.worker}`;
}

const __exports = { run };
export { run };
export default __exports;
