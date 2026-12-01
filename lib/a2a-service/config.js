"use strict";

// A2A instance configuration. This file is deliberately small: an A2A
// instance carries protocol/transport parameters and instance overrides only.
// Agent identity, model, tools, permissions, autonomy, loops and AgentCard
// metadata belong to the Agent Profile (docs/runtime/a2a-service.md §4.2).

import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "../paths/index.js";

export const DEFAULT_A2A_CONFIG_FILE = path.join(PROJECT_ROOT, "user", "a2a.json");
export const DEFAULT_A2A_DIR = path.join(PROJECT_ROOT, "data", "a2a");
export const A2A_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

const DEFAULTS = {
  host: "127.0.0.1",
  port: 8787,
  tokenEnv: "A2A_TOKEN",
  requestTimeoutMs: 300_000,
  leaseTtlMs: 60_000,
  submittedTtlMs: 86_400_000,
};

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJson(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`invalid JSON in ${file}: ${(error && error.message) || error}`);
  }
}

function positiveInt(value, fallback, label) {
  if (value == null) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || Math.floor(number) !== number) {
    throw new Error(`${label} must be a positive integer`);
  }
  return number;
}

function portInt(value, fallback) {
  if (value == null) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || Math.floor(number) !== number || number < 0) {
    throw new Error("port must be a non-negative integer");
  }
  if (number > 65535) throw new Error("port is out of range");
  return number;
}

function resolveWorkspace(raw) {
  if (raw == null) return null;
  if (typeof raw !== "string") throw new Error("workspace must be a string");
  const value = raw.trim();
  if (!value) return null;
  // A relative instance workspace is relative to the project, not to the
  // process cwd: a service started from systemd must resolve the same path.
  return path.isAbsolute(value) ? value : path.resolve(PROJECT_ROOT, value);
}

function normalizeInstance(raw, index) {
  if (!isObject(raw)) throw new Error(`instances[${index}] must be an object`);
  const id = String(raw.id || "").trim();
  if (!A2A_ID_PATTERN.test(id)) throw new Error(`instances[${index}].id is invalid`);
  const agent = raw.agent == null ? "" : String(raw.agent).trim();
  const host = raw.host == null ? DEFAULTS.host : String(raw.host).trim();
  if (!host) throw new Error(`instances[${index}].host must not be empty`);
  const port = portInt(raw.port, DEFAULTS.port);
  const tokenEnv = raw.tokenEnv == null ? DEFAULTS.tokenEnv : String(raw.tokenEnv).trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tokenEnv)) {
    throw new Error(`instances[${index}].tokenEnv is invalid`);
  }
  const baseUrl = raw.baseUrl == null ? null : String(raw.baseUrl).trim();
  if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
    throw new Error(`instances[${index}].baseUrl must be an http(s) URL`);
  }
  return {
    id,
    enabled: raw.enabled == null ? true : raw.enabled !== false,
    agent,
    // A Profile workspace is only a default. An instance workspace overrides
    // it; the resolved value is passed as a session parameter, never stored
    // back into the Profile.
    workspace: resolveWorkspace(raw.workspace),
    host,
    port,
    baseUrl,
    tokenEnv,
    requestTimeoutMs: positiveInt(raw.requestTimeoutMs, DEFAULTS.requestTimeoutMs, `instances[${index}].requestTimeoutMs`),
    leaseTtlMs: positiveInt(raw.leaseTtlMs, DEFAULTS.leaseTtlMs, `instances[${index}].leaseTtlMs`),
    submittedTtlMs: positiveInt(raw.submittedTtlMs, DEFAULTS.submittedTtlMs, `instances[${index}].submittedTtlMs`),
  };
}

export function normalizeA2AConfig(raw) {
  if (raw == null) return { instances: [] };
  if (!isObject(raw)) throw new Error("a2a config must be an object");
  const list = raw.instances == null ? [] : raw.instances;
  if (!Array.isArray(list)) throw new Error("a2a config instances must be an array");
  const seen = new Set();
  const instances = list.map((entry, index) => {
    const instance = normalizeInstance(entry, index);
    if (seen.has(instance.id)) throw new Error(`duplicate a2a instance id "${instance.id}"`);
    seen.add(instance.id);
    return instance;
  });
  return { instances };
}

export function loadA2AConfig({ file = DEFAULT_A2A_CONFIG_FILE, env = process.env } = {}) {
  const resolved = env && env.A2A_CONFIG ? path.resolve(String(env.A2A_CONFIG)) : file;
  const raw = readJson(resolved);
  const config = normalizeA2AConfig(raw);
  return { ...config, file: resolved };
}

export function findA2AInstance(config, instanceId) {
  const id = String(instanceId || "");
  return (config && Array.isArray(config.instances))
    ? config.instances.find((instance) => instance.id === id) || null
    : null;
}

export function instanceBaseUrl(instance, address = null) {
  if (instance && instance.baseUrl) return String(instance.baseUrl).replace(/\/+$/, "");
  if (address && address.url) return String(address.url).replace(/\/+$/, "");
  const host = instance ? instance.host : DEFAULTS.host;
  const port = address && address.port != null ? address.port : (instance ? instance.port : DEFAULTS.port);
  return `http://${host}:${port}`;
}

export function publicTokenFor(instance, env = process.env) {
  if (!instance || !instance.tokenEnv) return null;
  const value = env ? env[instance.tokenEnv] : null;
  return value && String(value).trim() ? String(value).trim() : null;
}

export default {
  DEFAULT_A2A_CONFIG_FILE,
  DEFAULT_A2A_DIR,
  A2A_ID_PATTERN,
  normalizeA2AConfig,
  loadA2AConfig,
  findA2AInstance,
  instanceBaseUrl,
  publicTokenFor,
};
