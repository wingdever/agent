"use strict";

// Continue a Task in the same external worker session. Unlike router_dispatch,
// this does not create a new Task: it appends an Assignment to an existing Task
// so the worker keeps its CodeBuddy conversation, cwd and prior context.

async function run(args, exec) {
  const { task_id: taskId, prompt, description } = args || {};
  const grant = exec && exec.capabilities && exec.capabilities["router.dispatch"];
  if (!grant || typeof grant.continueTask !== "function") {
    return { text: "Error: router continue is unavailable in this context", isError: true };
  }
  const started = await grant.continueTask({ taskId, prompt, description });
  return `continued ${started.worker}`;
}

const __exports = { run };
export { run };
export default __exports;
