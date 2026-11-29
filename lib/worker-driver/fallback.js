"use strict";

// Shared mapping from a worker turn's end state to a structured Report. Used
// by the router (when a bridge is unreachable) and by the worker bridge (when
// a worker ends without calling router_report).

export function fallbackReport(result, error) {
  if (error) return { status: "failed", summary: error.message || String(error) };
  if (result && result.stopReason === "cancelled") {
    return { status: "failed", summary: "The worker was cancelled before it reported." };
  }
  if (result && result.stopReason === "max_tokens") {
    return { status: "blocked", summary: "The worker ran out of room before it reported." };
  }
  return { status: "blocked", summary: "The worker ended its turn without calling router_report." };
}

export default { fallbackReport };
