"use strict";

// Consumer-side discovery of codebuddy-service. The service owns its config
// (codebuddy.json in its repo root: host/port) and its bearer token (data/
// service-token). The agent only reads them; it never writes the config or
// starts/stops the service process. Env overrides: CODEBUDDY_SERVICE_URL,
// CODEBUDDY_SERVICE_TOKEN, CODEBUDDY_SERVICE_REPO.

import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "../paths/index.js";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 18870;

/** Absolute path to the sibling codebuddy-service checkout. */
export function serviceRepoRoot() {
  if (process.env.CODEBUDDY_SERVICE_REPO) return path.resolve(process.env.CODEBUDDY_SERVICE_REPO);
  return path.resolve(PROJECT_ROOT, "..", "codebuddy-service");
}

export function serviceConfigFile() {
  return path.join(serviceRepoRoot(), "codebuddy.json");
}

export function serviceConfig() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(serviceConfigFile(), "utf8"));
  } catch (_) {
    raw = {};
  }
  const host = raw && typeof raw.host === "string" && raw.host ? raw.host : DEFAULT_HOST;
  const port = raw && Number.isInteger(raw.port) ? raw.port : DEFAULT_PORT;
  return { host, port };
}

export function serviceEndpoint() {
  if (process.env.CODEBUDDY_SERVICE_URL) return String(process.env.CODEBUDDY_SERVICE_URL).replace(/\/+$/, "");
  const { host, port } = serviceConfig();
  const advertised = host === "0.0.0.0" ? "127.0.0.1" : host;
  return `http://${advertised}:${port}`;
}

export function serviceToken() {
  if (process.env.CODEBUDDY_SERVICE_TOKEN) return String(process.env.CODEBUDDY_SERVICE_TOKEN);
  try {
    return fs.readFileSync(path.join(serviceRepoRoot(), "data", "service-token"), "utf8").trim() || null;
  } catch (_) {
    return null;
  }
}

async function serviceRequest(route, { method = "GET", body = null, timeoutMs = 3000, fetchImpl = globalThis.fetch } = {}) {
  const token = serviceToken();
  const headers = { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const signal = AbortSignal.timeout(timeoutMs);
  const response = await fetchImpl(`${serviceEndpoint()}${route}`, {
    method,
    headers,
    signal,
    ...(body == null ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : {}; } catch (_) { parsed = { raw: text }; }
  if (!response.ok) throw new Error(parsed.error || `codebuddy-service returned ${response.status}`);
  return parsed;
}

export async function listInstances(options = {}) {
  const list = await serviceRequest("/instances", options);
  return Array.isArray(list) ? list : [];
}

export async function createInstance(spec, options = {}) {
  return serviceRequest("/instances", { ...options, method: "POST", body: spec });
}

export async function health(options = {}) {
  await serviceRequest("/health", { ...options, timeoutMs: 1500 });
  return true;
}

export default {
  serviceRepoRoot,
  serviceConfigFile,
  serviceConfig,
  serviceEndpoint,
  serviceToken,
  listInstances,
  createInstance,
  health,
};
