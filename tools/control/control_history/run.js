"use strict";

export default {
  async run(args = {}, exec = {}) {
    const grant = exec.capabilities && exec.capabilities["control.read"];
    if (!grant) return { text: "Error: management control plane is unavailable", isError: true };
    const rows = await grant.history({ limit: args.limit });
    return { text: JSON.stringify({ events: rows }), meta: { count: rows.length } };
  },
};
