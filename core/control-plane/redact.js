"use strict";

// Redact management parameters before they reach the audit table. Redaction
// happens here once; handlers never have to remember which fields are secret.

const SECRET_KEY = /^(api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret|authorization|cookie|set-cookie|headers)$/i;
const MAX_STRING = 4000;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function shouldRedact(key, extra) {
  if (SECRET_KEY.test(key)) return true;
  return extra.some((prefix) => key === prefix || key.startsWith(prefix + "."));
}

function visit(value, extra, depth) {
  if (depth > 8) return "[max-depth]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.length > MAX_STRING ? value.slice(0, MAX_STRING) + "…" : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((item) => visit(item, extra, depth + 1));
  if (!isPlainObject(value)) return String(value);
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = shouldRedact(key, extra) ? "[redacted]" : visit(item, extra, depth + 1);
  }
  return out;
}

export function redact(value, extraKeys = []) {
  return visit(value, Array.isArray(extraKeys) ? extraKeys : [], 0);
}

export default { redact };
