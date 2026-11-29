"use strict";

// Cross-domain Lark action helpers. Domain tables import from here; keep this
// file limited to values every domain needs (tokens, page caps, path policy).

import path from "path";
import { PROJECT_ROOT } from "../../../lib/paths/index.js";
import { ChannelError, ERROR_KINDS } from "../../../accounts/errors.js";

export function httpMethod(value) {
  const method = String(value || "").toUpperCase();
  if (!/^[A-Z]+$/.test(method)) throw new TypeError('api action needs "method", e.g. "GET"');
  return method;
}

/** A doc may be given as a bare token or a URL; both reduce to the last path segment. */

export function docToken(value) {
  const text = String(value).split("?")[0].split("#")[0];
  const tail = text.split("/").filter(Boolean).pop() || "";
  if (!tail) throw new TypeError('action needs "doc"');
  return tail;
}

/** The raw escape hatch only reaches documented open-platform paths. */
export function openApiPath(value) {
  const path = required(value, "path");
  if (!path.startsWith("/open-apis/")) throw new TypeError('api path must start with "/open-apis/"');
  return path;
}


export function listOf(value) {
  if (value === undefined || value === null || value === "") return [];
  const list = Array.isArray(value) ? value : String(value).split(",");
  return list.map((item) => String(item).trim()).filter(Boolean);
}

/**
 * Time filters are the one place where "3 days ago" has to become a number.
 * Accepted: unix seconds, 7d/1m/1y (calendar arithmetic, not 30-day buckets),
 * a full ISO timestamp, or YYYY-MM-DD. The date-only form is read as midnight
 * Asia/Shanghai, because that is where the workspace's clock is; guessing UTC
 * would shift a window by eight hours without anybody noticing.
 */

export const SEARCH_ENTITIES = Object.freeze({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " });

// Search answers with highlight-marked, HTML-escaped text ("<h>HOWTO</>").
// A caller wants the title, not the markup or the escaping.
export function plainText(value) {
  if (!value) return "";
  return String(value)
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
      if (body[0] === "#") {
        const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      return SEARCH_ENTITIES[body.toLowerCase()] ?? whole;
    });
}


export function clampPageSize(limit, cap = 200, fallback = 50) {
  const size = Number(limit);
  if (!Number.isFinite(size) || size <= 0) return fallback;
  return Math.min(cap, Math.floor(size));
}


export function resolveLocalPath(value, name, params = {}) {
  const given = required(value, name);
  const root = path.resolve(params.fileRoot || PROJECT_ROOT);
  const resolved = path.resolve(root, given);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new ChannelError(ERROR_KINDS.PLATFORM, `lark: ${name} must stay inside ${root} (got ${resolved})`);
  }
  return resolved;
}

export function resolveLocalDir(value, params = {}) {
  const root = path.resolve(params.fileRoot || PROJECT_ROOT);
  const resolved = path.resolve(root, String(value || "."));
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new ChannelError(ERROR_KINDS.PLATFORM, `lark: outputDir must stay inside ${root} (got ${resolved})`);
  }
  return resolved;
}

/** docx blocks are {block_id, block_type, parent_id, <type-keyed payload>}. */

export function required(value, name) {
  if (value === undefined || value === null || value === "") throw new TypeError(`action needs "${name}"`);
  return String(value);
}

export function firstI18nName(names) {
  if (!names || typeof names !== "object") return "";
  return names.zh_cn || Object.values(names).find((value) => typeof value === "string") || "";
}

export default {
  required, docToken, openApiPath, httpMethod, clampPageSize, listOf,
  plainText, resolveLocalPath, resolveLocalDir, firstI18nName,
};
