"use strict";

// Agent instructions are one text field/file with three optional Markdown
// blocks. Keeping the storage as text preserves hand-edited instructions and
// legacy `prompt` files; parsing only drops empty headings and lets the UI
// expose Policy / Workflow / Output separately.

const SECTIONS = [
  { key: "policy", title: "Policy" },
  { key: "workflow", title: "Workflow" },
  { key: "output", title: "Output" },
];
const HEADING = /^##[ \t]+(policy|workflow|output)[ \t]*$/i;
const FENCE = /^\s*(```|~~~)/;

function text(value) {
  return typeof value === "string" ? value.replace(/\r\n?/g, "\n") : "";
}

function append(parts, key, value) {
  const trimmed = value.trim();
  if (!trimmed) return;
  parts[key] = parts[key] ? parts[key] + "\n\n" + trimmed : trimmed;
}

/**
 * Split instructions into the three optional blocks plus a `preamble` for
 * text before the first recognized heading (or the whole text when there is
 * no heading, which is the legacy form).
 */
function parseInstructions(value) {
  const source = text(value);
  const parts = { preamble: "", policy: "", workflow: "", output: "" };
  if (!source.trim()) return parts;

  let current = "preamble";
  let buffer = [];
  let inFence = false;
  const flush = () => {
    append(parts, current, buffer.join("\n"));
    buffer = [];
  };

  for (const line of source.split("\n")) {
    // A heading-looking line inside a fenced code block is content, not a
    // section boundary.
    if (FENCE.test(line)) {
      inFence = !inFence;
      buffer.push(line);
      continue;
    }
    const match = !inFence && line.match(HEADING);
    if (match) {
      flush();
      current = match[1].toLowerCase();
      continue;
    }
    buffer.push(line);
  }
  flush();
  return parts;
}

/** Render only non-empty blocks, preserving the optional preamble first. */
function renderInstructions(parts = {}) {
  const out = [];
  const preamble = text(parts.preamble).trim();
  if (preamble) out.push(preamble);
  for (const section of SECTIONS) {
    const body = text(parts[section.key]).trim();
    if (body) out.push("## " + section.title + "\n\n" + body);
  }
  return out.join("\n\n");
}

/** Canonical form: parse and re-render, so empty headings and extra blank lines disappear. */
function normalizeInstructions(value) {
  return renderInstructions(parseInstructions(value));
}

const __exports = { SECTIONS, parseInstructions, renderInstructions, normalizeInstructions };
export { SECTIONS, parseInstructions, renderInstructions, normalizeInstructions };
export default __exports;
