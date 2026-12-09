"use strict";

// Consumer-side discovery of channel-service instances.
//
// channel-service owns the instance config (channels.json in its repo root,
// gitignored). This core knows where that repo lives by convention: both
// checkouts sit under the same parent directory, so the service repo is
// <agent root>/../channel-service. Only id/type/enabled/servicePort are read;
// credentials stay in the service repo and are never copied here.

import fs from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./../paths/index.js";

export function channelEnv(instanceId, field) {
  return `CHANNEL_${String(instanceId).toUpperCase().replace(/[^A-Z0-9]/g, "_")}_${field}`;
}

/** Absolute path to the sibling channel-service checkout. */
export function serviceRepoRoot() {
  if (process.env.CHANNEL_SERVICE_REPO) return path.resolve(process.env.CHANNEL_SERVICE_REPO);
  return path.resolve(PROJECT_ROOT, "..", "channel-service");
}

/** Absolute path to the service's instance config. */
export function serviceConfigFile() {
  return path.join(serviceRepoRoot(), "channels.json");
}

/**
 * Read the service's enabled instances as consumer targets.
 * Each target: { id, type, endpoint }. endpoint prefers an instance env var,
 * then the servicePort from config on loopback.
 */
export function discoverConsumerTargets({ env = process.env, configFile = serviceConfigFile() } = {}) {
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(configFile, "utf8")); }
  catch (_) { return []; }
  const rows = Array.isArray(parsed && parsed.channels) ? parsed.channels : [];
  return rows
    .filter((row) => row && row.enabled !== false && row.id)
    .map((row) => {
      const id = String(row.id);
      const fromEnv = env[channelEnv(id, "SERVICE_ENDPOINT")];
      const port = Number(row.options && row.options.servicePort);
      const endpoint = fromEnv
        || (Number.isInteger(port) && port > 0 ? `http://127.0.0.1:${port}` : "");
      return { id, type: String(row.type || "channel"), endpoint };
    })
    .filter((target) => {
      if (target.endpoint) return true;
      console.error(`[channel-discovery] instance ${target.id} has no servicePort or SERVICE_ENDPOINT`);
      return false;
    });
}

/**
 * Bearer token for the consumer's HTTP/SSE calls. Environment wins; otherwise
 * read the same token file the service uses (service data root /channels).
 */
export function consumerToken({ env = process.env, dataRoot = serviceRepoRoot() } = {}) {
  if (env && env.CHANNEL_SERVICE_TOKEN) return String(env.CHANNEL_SERVICE_TOKEN);
  try {
    const value = fs.readFileSync(path.join(dataRoot, "channels", "service-token"), "utf8").trim();
    return value || null;
  } catch (_) {
    return null;
  }
}

export default { channelEnv, serviceRepoRoot, serviceConfigFile, discoverConsumerTargets, consumerToken };
