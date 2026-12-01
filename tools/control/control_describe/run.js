"use strict";

export default {
  async run(args = {}, exec = {}) {
    const grant = exec.capabilities && exec.capabilities["control.read"];
    if (!grant) return { text: "Error: management control plane is unavailable", isError: true };
    const command = await grant.describe(args.name);
    return { text: JSON.stringify({ command }), meta: { command: args.name } };
  },
};
