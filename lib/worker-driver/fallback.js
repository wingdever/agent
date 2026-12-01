"use strict";

// Shared mapping for a failed bridge call. This is only used by the router when
// the bridge itself cannot be reached or rejects the assignment; normal worker
// turns are reported by the bridge from the ACP final output.

export function fallbackReport(result, error) {
  if (error) return { status: "failed", summary: error.message || String(error) };
  if (result && result.stopReason === "cancelled") {
    return { status: "failed", summary: "The worker was cancelled before it produced output." };
  }
  if (result && result.stopReason === "max_tokens") {
    return { status: "blocked", summary: "The worker ran out of room before producing output." };
  }
  return { status: "blocked", summary: "The bridge ended without producing a final output." };
}

export default { fallbackReport };
