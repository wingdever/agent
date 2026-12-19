"use strict";

// Render a device-link UI tree (agent-specs docs/v1/device-link/ui-tree.md) as
// compact text for a model. Structure is shown by indentation with each node's
// own name; nodes that accept actions carry their full id in [brackets], since
// that id is what phone_ui_act takes, and so do nodes whose text was shortened
// ("cut"), since phone_ui_view reads one node in full by id.

const DEFAULT_MAX_CHARS = 16000;
const TEXT_MAX = 300;
export const CUT = "cut: read all with node_id";

export function requireDeviceUi(exec) {
  const grant = exec && exec.capabilities && exec.capabilities["device.ui"];
  if (!grant) throw new Error("device-link is not available in this execution context");
  return grant;
}

function quote(text, max = TEXT_MAX) {
  const flat = String(text).replace(/\s+/g, " ").trim();
  return JSON.stringify(flat.length > max ? flat.slice(0, max) + "…" : flat);
}

function lastSegment(id) {
  const parts = String(id || "").split("/");
  return parts[parts.length - 1] || "?";
}

function flatLength(text) {
  return String(text || "").replace(/\s+/g, " ").trim().length;
}

// Shortened by the phone (flag) or by this renderer's own quote limit.
function isCut(node) {
  return node.cut === true || flatLength(node.text) > TEXT_MAX;
}

function flagsOf(node) {
  const out = [];
  const state = node.state || {};
  if (state.checked) out.push("checked");
  if (state.selected) out.push("selected");
  if (state.pressed) out.push("pressed");
  if (state.enabled === false) out.push("disabled");
  if (node.offscreen) out.push("offscreen");
  if (node.covered) out.push("covered: no actions");
  if (node.protected) out.push("protected: user only");
  if (node.secret) out.push("secret: value hidden");
  if (isCut(node)) out.push(CUT);
  return out;
}

function renderNode(node, depth, lines) {
  if (!node || typeof node !== "object") return;
  const actions = Array.isArray(node.actions) ? node.actions : [];
  // The last id segment keeps a repeated item's key (session[23]); a bare name would not.
  const parts = [actions.length || isCut(node) ? `[${node.id}]` : lastSegment(node.id)];
  if (node.type && node.type !== "container") parts.push(node.type);
  if (node.text) parts.push(quote(node.text));
  if (node.desc && node.desc !== node.text) parts.push(`(${node.desc})`);
  const flags = flagsOf(node);
  if (flags.length) parts.push(`{${flags.join(", ")}}`);
  if (actions.length) parts.push("→ " + actions.join(" | "));
  lines.push("  ".repeat(depth) + parts.join(" "));
  for (const child of node.children || []) renderNode(child, depth + 1, lines);
}

function screenLine(screen = {}) {
  const bits = [`SCREEN ${screen.page || "?"}`];
  if (screen.title) bits[0] += ` ${quote(screen.title, 80)}`;
  if (screen.agent) bits.push(`agent=${screen.agent}`);
  if (screen.sessionId != null) bits.push(`session=${screen.sessionId}`);
  bits.push(`busy=${screen.busy ? "yes" : "no"}`);
  bits.push(`layers: ${(screen.layers || []).join(" › ") || "?"}`);
  return bits.join(" · ");
}

export function renderUi(result = {}, { maxChars = DEFAULT_MAX_CHARS, head = [] } = {}) {
  if (result.enabled === false) return [...head, "The phone app reports no UI tree (WebView not ready)."].join("\n");
  const screen = result.screen || {};
  const lines = [...head, screenLine(screen)];
  const global = screen.actions || [];
  if (global.length) lines.push(`GLOBAL (node_id "screen"): ${global.join(" | ")}`);
  if (screen.truncated) lines.push("NOTE: the phone shortened offscreen text to fit one frame.");
  lines.push("");
  const root = result.ui || {};
  // The root only groups layers; start from the layers themselves.
  for (const layer of root.children || []) renderNode(layer, 0, lines);
  let text = lines.join("\n");
  const limit = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : DEFAULT_MAX_CHARS;
  if (text.length > limit) text = text.slice(0, limit) + `\n… [truncated at ${limit} chars]`;
  return text;
}

// One node's whole text (device.ui.text): a header, then the text verbatim.
export function renderText(result = {}) {
  const text = typeof result.text === "string" ? result.text : "";
  const length = Number.isFinite(result.length) ? result.length : text.length;
  let head = `TEXT of ${result.nodeId || "?"} (${result.type || "container"}, ${length} chars`;
  if (result.truncated) head += `, first ${text.length} shown`;
  head += ")";
  return text ? `${head}\n${text}` : `${head}\n(empty)`;
}

export function uiMeta(base, result = {}) {
  const screen = result.screen || {};
  return { ...base, page: screen.page || null, busy: !!screen.busy, layers: screen.layers || [] };
}
