"use strict";

// Start one independent A2A service process. This module owns the instance
// lock, the service token, the SQLite task DB and the HTTP surface; it never
// imports core/, creates an Agent or runs a turn.
//
// docs/runtime/a2a-service.md §1.1, §3, §6.

import fs from "node:fs";
import path from "node:path";
import { loadAgentProfile } from "../agent-profile/index.js";
import { DEFAULT_A2A_DIR, findA2AInstance, loadA2AConfig, publicTokenFor } from "./config.js";
import { acquireA2ALock } from "./lock.js";
import { ensureA2AServiceToken, readA2AServiceToken } from "./token.js";
import { createA2ATaskStore } from "./task-store.js";
import { A2AProtocolService } from "./protocol.js";
import { A2AHttpServer } from "./http.js";

export function a2aTaskFile(instanceId, { dir = DEFAULT_A2A_DIR } = {}) {
  return path.join(dir, `history-${instanceId}.db`);
}

export async function startA2AService({
  instanceId,
  configFile = null,
  env = process.env,
  host = null,
  port = null,
  taskFile = null,
  publicToken = null,
  serviceToken = null,
  profile = null,
  log = (line) => console.log(line),
  sweepIntervalMs = 5_000,
} = {}) {
  if (!instanceId) throw new TypeError("startA2AService needs instanceId");
  const config = loadA2AConfig({ file: configFile || undefined, env });
  const instance = findA2AInstance(config, instanceId);
  if (!instance) throw new Error(`unknown a2a instance "${instanceId}"`);
  if (!instance.enabled) throw new Error(`a2a instance "${instanceId}" is disabled`);
  if (instance.workspace) {
    // An explicit instance workspace is a real instance parameter. A bad path
    // refuses this instance instead of silently falling back to the Profile.
    try {
      const real = fs.realpathSync(instance.workspace);
      if (!fs.statSync(real).isDirectory()) throw new Error("not a directory");
    } catch (error) {
      throw new Error(`a2a instance "${instanceId}" workspace is invalid: ${(error && error.message) || error}`);
    }
  }

  const effectiveHost = host || instance.host;
  const effectivePort = port == null ? instance.port : Number(port);
  const taskPath = taskFile || a2aTaskFile(instance.id);
  const lock = acquireA2ALock(instance.id);
  let store = null;
  let service = null;
  let httpServer = null;
  let sweeper = null;
  let stopped = false;

  try {
    const token = serviceToken || readA2AServiceToken({ env }) || ensureA2AServiceToken({ env });
    const publicAuthToken = publicToken == null ? publicTokenFor(instance, env) : publicToken;
    if (!publicAuthToken) log(`[a2a] instance ${instance.id} has no public token; unauthenticated endpoint`);

    store = await createA2ATaskStore({ file: taskPath, log });
    if (!profile && instance.agent) {
      try {
        profile = loadAgentProfile(instance.agent);
      } catch (error) {
        // The service can still accept tasks before a core attaches. The
        // missing Profile is reported by health and tasks stay SUBMITTED until
        // submittedTtlMs, then expire. Never invent an identity here.
        log(`[a2a] profile "${instance.agent}" failed to load: ${(error && error.message) || error}`);
        profile = null;
      }
    }
    service = new A2AProtocolService({
      instance,
      taskStore: store,
      profile,
      tokenRequired: Boolean(publicAuthToken),
      logger: console,
    });
    httpServer = new A2AHttpServer({
      service,
      publicToken: publicAuthToken,
      serviceToken: token,
      host: effectiveHost,
      port: effectivePort,
      baseUrl: instance.baseUrl || null,
      logger: console,
    });
    const address = await httpServer.start();
    const effectiveBase = instance.baseUrl || address.url;
    service.setBaseUrl(effectiveBase);
    if (sweepIntervalMs > 0) {
      sweeper = setInterval(() => {
        try { service.sweep(); } catch (error) {
          log(`[a2a] sweep failed: ${(error && error.message) || error}`);
        }
      }, sweepIntervalMs);
      if (typeof sweeper.unref === "function") sweeper.unref();
    }
    log(`[a2a] instance ${instance.id} listening on ${address.host}:${address.port}`);

    return {
      instance,
      config,
      service,
      taskStore: store,
      http: httpServer,
      address: { ...address, baseUrl: effectiveBase },
      async stop() {
        if (stopped) return;
        stopped = true;
        if (sweeper) clearInterval(sweeper);
        sweeper = null;
        try { if (httpServer) await httpServer.stop(); } catch (_) {}
        try { if (store) store.close(); } catch (_) {}
        try { lock.release(); } catch (_) {}
      },
    };
  } catch (error) {
    if (sweeper) clearInterval(sweeper);
    try { if (httpServer) await httpServer.stop(); } catch (_) {}
    try { if (store) store.close(); } catch (_) {}
    try { lock.release(); } catch (_) {}
    throw error;
  }
}

export default { startA2AService, a2aTaskFile };
