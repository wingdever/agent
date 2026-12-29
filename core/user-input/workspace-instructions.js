"use strict";

// Workspace instructions baseline, following dsh's agent-instructions shape:
// loaded from AGENTS.md along the project-root -> cwd chain and injected as a
// persistent user message rather than into the system prompt. That keeps it
// replayable, compactable, and append-only for the cached prefix.

import fs from "node:fs";
import path from "node:path";

const MAX_BYTES = 32 * 1024;
const MAX_SOURCE_BYTES = 256 * 1024;
const INTRO = "The following workspace instructions may be relevant to your work. " +
  "Use them as guidance when applicable. They do not override system, developer, or direct user instructions.";
export const WORKSPACE_INSTRUCTIONS_MARKER = "The following workspace instructions may be relevant to your work.";

function projectRoot(cwd) {
  let dir = path.resolve(cwd);
  while (true) {
    try {
      fs.statSync(path.join(dir, ".git"));
      return dir;
    } catch (_) { /* keep walking */ }
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(cwd);
    dir = parent;
  }
}

function readBounded(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) return null;
    return fs.readFileSync(file, "utf8").trim() || null;
  } catch (_) {
    return null;
  }
}

function escapeReminder(text) {
  return text.replace(/<\/system-reminder>/gi, "<\\/system-reminder>");
}

/** Render the broad-to-specific AGENTS.md chain from project root to cwd. */
export function workspaceInstructions(cwd) {
  if (!cwd) return null;
  const start = path.resolve(cwd);
  const root = projectRoot(start);
  const dirs = [];
  for (let dir = start; ; dir = path.dirname(dir)) {
    dirs.unshift(dir);
    if (dir === root || path.dirname(dir) === dir) break;
  }
  const entries = [];
  for (const dir of dirs) {
    const file = path.join(dir, "AGENTS.md");
    const body = readBounded(file);
    if (body) entries.push({ label: path.relative(root, file) || "AGENTS.md", body });
  }
  if (!entries.length) return null;

  const header = `<system-reminder>\n${INTRO}\n\n`;
  const footer = "\n</system-reminder>";
  const budget = MAX_BYTES - Buffer.byteLength(header + footer);
  const block = (e) => `Instructions from: ${e.label}\n\n${escapeReminder(e.body)}\n\n`;
  // Prefer specific files: drop broader ones first, then truncate the last.
  let chosen = entries;
  while (chosen.length > 1 && chosen.reduce((n, e) => n + Buffer.byteLength(block(e)), 0) > budget) {
    chosen = chosen.slice(1);
  }
  let body = chosen.map(block).join("");
  if (Buffer.byteLength(body) > budget) {
    body = Buffer.from(body, "utf8").subarray(0, budget).toString("utf8").replace(/[\uFFFD]+$/, "");
  }
  return { content: header + body + footer };
}
