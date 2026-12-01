"use strict";

// Universal management tool. The command catalog + ControlPlane enforce
// authorization; this file only translates a confirmation challenge into the
// existing interaction approval surface, then continues with the same challenge.

function text(value) {
  return JSON.stringify(value == null ? null : value);
}

export default {
  async run(args = {}, exec = {}) {
    const grant = exec.capabilities && exec.capabilities["control.manage"];
    if (!grant) return { text: "Error: management control plane is unavailable", isError: true };
    let result = await grant.invoke(args.command, args.params || {}, {
      dryRun: args.dryRun === true,
    });

    if (result && result.status === "confirmation_required") {
      const approval = exec.capabilities && exec.capabilities["interaction.approval"];
      if (!approval || typeof approval.request !== "function") {
        return { text: text(result), meta: { status: "confirmation_required" } };
      }
      const decision = await approval.request({
        name: "control_invoke",
        args: { command: args.command, params: args.params || {}, preview: result.preview },
        permission: "ask",
      });
      if (decision !== "approve") {
        return { text: "Error: user denied the management command", isError: true, meta: { status: "denied" } };
      }
      result = await grant.confirm(result.confirmationId);
    }

    return {
      text: text(result),
      meta: { command: args.command, status: (result && result.status) || "ok" },
    };
  },
};
