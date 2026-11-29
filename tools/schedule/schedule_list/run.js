"use strict";

export default {
  async run(args = {}, exec = {}) {
    const grant = exec.capabilities && exec.capabilities["schedule.manage"];
    if (!grant) return { text: "Error: scheduled tasks are unavailable in this context", isError: true };
    const page = await grant.list(exec.sessionId, {
      active: args.active,
      limit: args.limit,
      offset: args.offset,
    });
    return { text: JSON.stringify(page), meta: { total: page.total, shown: page.shown } };
  },
};
