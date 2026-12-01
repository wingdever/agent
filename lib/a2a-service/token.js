"use strict";

// Internal service token for the core side of A2A. This is distinct from the
// public bearer token in each instance's tokenEnv: the public token lets an
// external A2A client submit tasks, the service token lets one local core claim
// and settle them. Never reuse AGENT_SERVICE_TOKEN (docs/runtime/a2a-service.md §8).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_A2A_DIR } from "./config.js";

export const A2A_SERVICE_TOKEN_FILE = path.join(DEFAULT_A2A_DIR, "service-token");
export const A2A_SERVICE_TOKEN_ENV = "A2A_SERVICE_TOKEN";

export function readA2AServiceToken({ file = A2A_SERVICE_TOKEN_FILE, env = process.env } = {}) {
  const fromEnv = env ? env[A2A_SERVICE_TOKEN_ENV] : null;
  if (fromEnv && String(fromEnv).trim()) return String(fromEnv).trim();
  try {
    const value = fs.readFileSync(file, "utf8").trim();
    return value || null;
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
}

export function ensureA2AServiceToken({ file = A2A_SERVICE_TOKEN_FILE, env = process.env } = {}) {
  const existing = readA2AServiceToken({ file, env });
  if (existing) return existing;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const token = crypto.randomBytes(32).toString("hex");
  try {
    const fd = fs.openSync(file, "wx", 0o600);
    fs.writeFileSync(fd, token + "\n");
    fs.closeSync(fd);
    return token;
  } catch (error) {
    if (error && error.code === "EEXIST") {
      const value = fs.readFileSync(file, "utf8").trim();
      if (value) return value;
    }
    throw error;
  }
}

export default {
  A2A_SERVICE_TOKEN_FILE,
  A2A_SERVICE_TOKEN_ENV,
  readA2AServiceToken,
  ensureA2AServiceToken,
};
