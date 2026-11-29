"use strict";

// Instruction prefix for one worker assignment. Shared by the bridge (which
// drives the worker) and the router's report server (which advertises the
// tool), so the worker hears the same contract from both sides.

export const WORKER_INSTRUCTION = [
  "You are a worker completing one router assignment.",
  "Work in the session cwd. Do not ask questions and do not delegate.",
  "When you are done, call the router_report tool exactly once with a status",
  "and a short summary, then stop.",
].join(" ");

export function buildWorkerPrompt(prompt) {
  return `${WORKER_INSTRUCTION}\n\nAssignment:\n${prompt}`;
}

export default { WORKER_INSTRUCTION, buildWorkerPrompt };
