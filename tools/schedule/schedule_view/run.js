"use strict";

export default {
  async run(args = {}, exec = {}) {
    const grant = exec.capabilities && exec.capabilities["schedule.manage"];
    if (!grant) return { text: "Error: scheduled tasks are unavailable in this context", isError: true };
    const task = await grant.view(exec.sessionId, args.id);
    return { text: JSON.stringify(task), meta: { schedule_id: task.id, revision: task.revision, status: task.status } };
  },
};
