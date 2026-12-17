"use strict";

// Bridge from the UI-facing RPC surface to the independent device-link command
// surface. device.* commands do NOT live in core.rpc (they belong to the
// device-link spec); these bridges let the local UI drive the device-link
// manager without merging the two command namespaces.

const callParams = {
  type: "object",
  properties: {
    fn: { type: "string" },
    params: { type: "object" },
  },
  required: ["fn"],
  additionalProperties: false,
};
const noParams = { type: "object", properties: {}, additionalProperties: false };

function requireManager(core) {
  const link = core && core.deviceLink;
  if (!link || typeof link.call !== "function") {
    throw new Error("device-link is not available");
  }
  return link;
}

export default function defineDeviceCommands(rpc) {
  rpc.define({
    name: "device.call",
    params: callParams,
    handler: async (core, params) => requireManager(core).call(params.fn, params.params || {}),
  });

  rpc.define({
    name: "device.status",
    params: noParams,
    handler: (core) => requireManager(core).status(),
  });

  rpc.define({
    name: "device.connect",
    params: noParams,
    handler: (core) => requireManager(core).connect(),
  });

  rpc.define({
    name: "device.disconnect",
    params: noParams,
    handler: (core) => requireManager(core).disconnect(),
  });
}
