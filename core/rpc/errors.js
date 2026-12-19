"use strict";

// RPC error codes: a client branches on `code`, people read `error`.
// Shared with mobile-agent (agent-specs docs/v1/rpc/events.md, "error").
// Codes outside this list are reported as "internal".

export const RPC_ERROR_CODES = Object.freeze([
  "unknown_command",
  "invalid_params",
  "permission_denied",
  "not_found",
  "cancelled",
  "unpaired",
  "internal",
]);

export function rpcError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function errorCode(error) {
  const code = error && error.code;
  return RPC_ERROR_CODES.includes(code) ? code : "internal";
}

const __exports = { RPC_ERROR_CODES, rpcError, errorCode };
export default __exports;
