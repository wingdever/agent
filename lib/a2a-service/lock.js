"use strict";

// One A2A service owns one instance. The lock is an atomic wx file under
// data/a2a and names the pid so a crashed process does not block a restart.

import fs from "node:fs";
import path from "node:path";
import { DEFAULT_A2A_DIR } from "./config.js";

export function a2aLockFile(instanceId, { dir = DEFAULT_A2A_DIR } = {}) {
  return path.join(dir, `run-${instanceId}.lock`);
}

function isAlive(pid) {
  const value = Number(pid);
  if (!Number.isInteger(value) || value <= 0) return false;
  try {
    process.kill(value, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === "EPERM");
  }
}

function readOwner(file) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (_) {
    return null;
  }
}

/**
 * Acquire the per-instance service lock.
 * @returns {{file: string, pid: number, release: Function}}
 */
export function acquireA2ALock(instanceId, { dir = DEFAULT_A2A_DIR } = {}) {
  const file = a2aLockFile(instanceId, { dir });
  fs.mkdirSync(dir, { recursive: true });
  const payload = JSON.stringify({
    pid: process.pid,
    instanceId,
    startedAt: new Date().toISOString(),
  });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(file, "wx", 0o600);
      fs.writeFileSync(fd, payload);
      fs.closeSync(fd);
      let released = false;
      return {
        file,
        pid: process.pid,
        release() {
          if (released) return;
          released = true;
          try {
            const owner = readOwner(file);
            if (!owner || Number(owner.pid) === process.pid) fs.unlinkSync(file);
          } catch (_) {}
        },
      };
    } catch (error) {
      if (!error || error.code !== "EEXIST") throw error;
      const owner = readOwner(file);
      // An unreadable or dead owner is stale: remove it and retry once.
      if (owner && isAlive(owner.pid)) {
        throw new Error(`a2a instance "${instanceId}" is already running (pid ${owner.pid})`);
      }
      try {
        fs.unlinkSync(file);
      } catch (unlinkError) {
        if (!unlinkError || unlinkError.code !== "ENOENT") throw unlinkError;
      }
    }
  }
  throw new Error(`could not acquire a2a lock for "${instanceId}"`);
}

export default { a2aLockFile, acquireA2ALock };
