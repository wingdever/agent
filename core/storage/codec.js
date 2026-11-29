"use strict";

// Storage value codecs shared by Store and its domain repositories.
//
// pg-micro returns TIMESTAMP values as "YYYY-MM-DD HH:mm:ss.fff" in UTC but
// without a zone suffix; appending Z keeps schedule arithmetic from being
// reinterpreted in the host's local timezone.

export function utcTimestamp(v) {
  if (v == null) return v;
  if (v instanceof Date) return v.toISOString();
  const text = String(v);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) {
    return text.replace(" ", "T") + "Z";
  }
  return text;
}

export function parseJson(v) {
  if (v == null) return v;
  if (typeof v === "string") {
    try { return JSON.parse(v); } catch { return v; }
  }
  return v;
}

const __exports = { utcTimestamp, parseJson };
export default __exports;
