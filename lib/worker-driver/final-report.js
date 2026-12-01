"use strict";

// Map one ACP turn to the Router Report. CodeBuddy is not given a router MCP
// tool and is not required to understand Router report semantics: the bridge
// takes the final assistant text from the ACP turn and returns only that text.
// The remaining statuses are transport/terminal-state classifications.

export function finalReport(result, error) {
  if (error) return { status: "failed", summary: error.message || String(error) };
  const stopReason = result && result.stopReason;
  const summary = String((result && result.finalText) || "").trim();

  if (stopReason === "cancelled") {
    return { status: "failed", summary: summary || "The worker was cancelled before producing output." };
  }
  if (stopReason === "max_tokens" || stopReason === "max_turn_requests") {
    return {
      status: "blocked",
      summary: summary || "The worker hit its turn limit before producing output.",
    };
  }
  if (stopReason === "refusal") {
    return { status: "blocked", summary: summary || "The worker refused the assignment." };
  }
  if (!summary) {
    return { status: "blocked", summary: "The worker ended without producing a final output." };
  }
  return { status: "ready", summary };
}

export default { finalReport };
