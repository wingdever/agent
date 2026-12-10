"use strict";

// Consumer-side discovery of channel-service instances.
//
// channel-service owns the instance config (channels.json in its repo root,
// gitignored). This core knows where that repo lives by convention: both
// checkouts sit under the same parent directory, so the service repo is
// <agent root>/../channel-service. Only id, platform.basic and
// consumer.basic.servicePort are read; credentials stay in the service repo
// and are never copied here. Instances without an exposed HTTP service are
// skipped.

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

/** Data root shared with the service: history, archives, locks and tokens. */
export function serviceDataRoot({ env = process.env } = {}) {
  return env.CHANNEL_SERVICE_DATA_DIR
    ? path.resolve(env.CHANNEL_SERVICE_DATA_DIR)
    : serviceRepoRoot();
}

/**
 * Read the service's enabled instances as consumer targets.
 * Each target: { id, type, endpoint }. endpoint prefers an instance env var,
 * then consumer.basic.servicePort from config on loopback.
 */
export function discoverConsumerTargets({ env = process.env, configFile = serviceConfigFile() } = {}) {
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(configFile, "utf8")); }
  catch (_) { return []; }
  const rows = Array.isArray(parsed && parsed.channels) ? parsed.channels : [];
  return rows
    .filter((row) => {
      if (!row || !row.id) return false;
      const platformBasic = (row.platform && row.platform.basic) || {};
      const consumer = row.consumer;
      const consumerBasic = (consumer && consumer.basic) || {};
      return platformBasic.enabled !== false && Boolean(consumer) && consumerBasic.enabled !== false;
    })
    .map((row) => {
      const id = String(row.id);
      const fromEnv = env[channelEnv(id, "SERVICE_ENDPOINT")];
      const consumerBasic = (row.consumer && row.consumer.basic) || {};
      const port = Number(consumerBasic.servicePort);
      const endpoint = fromEnv
        || (Number.isInteger(port) && port > 0 ? `http://127.0.0.1:${port}` : "");
      const type = String(((row.platform && row.platform.basic) || {}).type || "channel");
      return { id, type, endpoint };
    })
    .filter((target) => {
      if (target.endpoint) return true;
      console.error(`[channel-discovery] instance ${target.id} has no consumer.basic.servicePort or SERVICE_ENDPOINT`);
      return false;
    });
}

/**
 * Read every platform-enabled instance as a storage target, including ones
 * that do not expose HTTP. Paths follow the service's own defaults and env
 * overrides so a pure-ingest instance is still readable.
 * Each target: { id, type, exposed, historyFile, archiveDir }.
 */
export function discoverHistoryTargets({
  env = process.env,
  configFile = serviceConfigFile(),
  dataRoot = serviceDataRoot({ env }),
} = {}) {
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(configFile, "utf8")); }
  catch (_) { return []; }
  const rows = Array.isArray(parsed && parsed.channels) ? parsed.channels : [];
  return rows
    .filter((row) => {
      if (!row || !row.id) return false;
      const platformBasic = (row.platform && row.platform.basic) || {};
      return platformBasic.enabled !== false;
    })
    .map((row) => {
      const id = String(row.id);
      const platformBasic = (row.platform && row.platform.basic) || {};
      const consumer = row.consumer;
      const consumerBasic = (consumer && consumer.basic) || {};
      return {
        id,
        type: String(platformBasic.type || "channel"),
        exposed: Boolean(consumer) && consumerBasic.enabled !== false,
        historyFile: env[channelEnv(id, "HISTORY_DB")]
          || env.CHANNEL_HISTORY_DB
          || path.join(dataRoot, "channels", `history-${id}.db`),
        archiveDir: env[channelEnv(id, "ARCHIVE_DIR")]
          || env.CHANNEL_ARCHIVE_DIR
          || path.join(dataRoot, "archive", "channel", id),
      };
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

export default {
  channelEnv,
  serviceRepoRoot,
  serviceConfigFile,
  serviceDataRoot,
  discoverConsumerTargets,
  discoverHistoryTargets,
  consumerToken,
};
