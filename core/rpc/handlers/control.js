"use strict";

// Control-plane self-description and confirmation endpoints. The actual
// management commands remain in their domain handlers; these four commands
// make the catalog inspectable and let a UI consume a server-issued challenge.

export default function defineControlCommands(rpc) {
  const catalogParams = {
    type: "object",
    properties: {
      domain: { type: "string" },
      withParams: { type: "boolean" },
    },
    additionalProperties: false,
  };
  const describeParams = {
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"],
    additionalProperties: false,
  };
  const historyParams = {
    type: "object",
    properties: { limit: { type: "integer" } },
    additionalProperties: false,
  };
  const confirmParams = {
    type: "object",
    properties: { confirmationId: { type: "string" } },
    required: ["confirmationId"],
    additionalProperties: false,
  };

  rpc.define({
    name: "control.catalog",
    params: catalogParams,
    handler: (core, params, ctx) => core.controlPlane.catalog(ctx.actor, params),
  });

  rpc.define({
    name: "control.describe",
    params: describeParams,
    handler: (core, params, ctx) => core.controlPlane.describe(ctx.actor, params.name),
  });

  rpc.define({
    name: "control.history",
    params: historyParams,
    handler: (core, params, ctx) => core.controlPlane.history(ctx.actor, params),
  });

  rpc.define({
    name: "control.confirm",
    params: confirmParams,
    handler: (core, params, ctx) => core.controlPlane.confirm(params.confirmationId, ctx.actor),
  });
}
