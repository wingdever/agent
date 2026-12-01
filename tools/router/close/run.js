"use strict";

// Close a Router Task after it no longer needs the worker session. Reports end
// Assignments; only this closes the Task thread and prevents further continuations.

async function run(args, exec) {
  const { task_id: taskId } = args || {};
  const grant = exec && exec.capabilities && exec.capabilities["router.dispatch"];
  if (!grant || typeof grant.closeTask !== "function") {
    return { text: "Error: router close is unavailable in this context", isError: true };
  }
  const closed = await grant.closeTask(taskId);
  return `closed task ${closed.taskId}`;
}

const __exports = { run };
export { run };
export default __exports;
