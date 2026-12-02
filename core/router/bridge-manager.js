"use strict";

// Starts and stops the single codebuddy bridge through the user systemd
// manager. Instances are workspaces and share this one process; the router
// never spawns a worker itself.

import { spawn } from "node:child_process";

const UNIT = "agent-bridge.service";

function defaultRunner(args) {
  return new Promise((resolve) => {
    const child = spawn("systemctl", ["--user", ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (err) => resolve({ code: -1, stdout, stderr: err.message }));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

export function createBridgeManager({ runSystemctl = defaultRunner, now = () => new Date() } = {}) {
  async function control(action) {
    // Plain systemctl start/stop already wait for the job to finish. With
    // Type=notify the start job completes only after the bridge sends READY=1.
    const result = await runSystemctl([action, UNIT]);
    if (result && result.code !== 0) {
      const detail = String(result.stderr || "").trim();
      throw new Error(detail || `systemctl ${action} failed (${result.code})`);
    }
    return { ok: true, unit: UNIT, at: now().toISOString() };
  }

  return {
    unit: UNIT,
    start: () => control("start"),
    stop: () => control("stop"),
  };
}

export default { createBridgeManager };
