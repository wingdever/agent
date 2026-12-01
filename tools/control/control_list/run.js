"use strict";

// Control-plane discovery: list the commands the current actor can see. This
// is the cheap first step before control_invoke; it does not execute anything.

export default {
  async run(args = {}, exec = {}) {
    const grant = exec.capabilities && exec.capabilities["control.read"];
    if (!grant) return { text: "Error: management control plane is unavailable", isError: true };
    const commands = await grant.catalog({
      domain: args.domain,
      withParams: args.withParams === true,
    });
    return {
      text: JSON.stringify({ commands }),
      meta: { count: commands.length },
    };
  },
};
