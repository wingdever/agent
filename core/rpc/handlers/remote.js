"use strict";

// Remote access management (agent-specs docs/v2/remote/auth.md). remote.pair
// itself is served by the remote listener, which sees the client certificate.
// Starting and answering pairing is for the computer's own user only; a paired
// device may list devices and revoke one (itself included).

import { rpcError } from "../../../lib/rpc-errors.js";

const empty = { type: "object", properties: {}, additionalProperties: false };

function localOnly(ctx) {
  const id = ctx && ctx.actor && ctx.actor.id;
  if (typeof id === "string" && id.startsWith("remote:")) {
    throw rpcError("permission_denied", "only the computer's own user can do this");
  }
}

function service(core) {
  if (!core.remote) throw rpcError("internal", "remote access is not available");
  return core.remote;
}

export default function defineRemoteCommands(rpc) {
  rpc.define({
    name: "remote.status",
    params: empty,
    handler: (core, _params, ctx) => { localOnly(ctx); return service(core).status(); },
  });
  // Turns the listener on or off now and remembers it in settings.remote.enabled.
  rpc.define({
    name: "remote.setEnabled",
    params: {
      type: "object",
      properties: { payload: { type: "object", properties: { enabled: { type: "boolean" } }, required: ["enabled"] } },
      required: ["payload"],
      additionalProperties: false,
    },
    handler: async (core, params, ctx) => {
      localOnly(ctx);
      const remote = service(core);
      const enabled = params.payload.enabled;
      if (enabled) await remote.startListener();
      else await remote.stopListener();
      const current = (core.config.readSettings().remote) || {};
      core.config.writeSettings({ remote: { ...current, enabled } });
      return remote.status();
    },
  });
  rpc.define({
    name: "remote.pairing.start",
    params: empty,
    handler: (core, _params, ctx) => { localOnly(ctx); return service(core).startPairing(); },
  });
  rpc.define({
    name: "remote.pairing.pending",
    params: empty,
    handler: (core, _params, ctx) => { localOnly(ctx); return service(core).pendingRequests(); },
  });
  rpc.define({
    name: "remote.pairing.answer",
    params: {
      type: "object",
      properties: {
        payload: {
          type: "object",
          properties: { fingerprint: { type: "string" }, allow: { type: "boolean" } },
          required: ["fingerprint", "allow"],
        },
      },
      required: ["payload"],
      additionalProperties: false,
    },
    handler: (core, params, ctx) => { localOnly(ctx); return service(core).answer(params.payload.fingerprint, params.payload.allow); },
  });
  rpc.define({
    name: "remote.devices",
    params: empty,
    handler: (core) => service(core).devices(),
  });
  rpc.define({
    name: "remote.revoke",
    params: {
      type: "object",
      properties: {
        payload: { type: "object", properties: { fingerprint: { type: "string" } }, required: ["fingerprint"] },
      },
      required: ["payload"],
      additionalProperties: false,
    },
    handler: (core, params) => service(core).revoke(params.payload.fingerprint),
  });
}
