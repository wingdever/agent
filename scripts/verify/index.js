#!/usr/bin/env node

"use strict";

// Parallel-development merge gate.
//
// Full:  npm run verify
// Fast:  npm run verify:fast   (skips the full test suite; graph + contracts only)

import { spawn } from "node:child_process";
import path from "path";
import { fileURLToPath } from "node:url";
import { checkRegistry } from "./registry-check.js";
import { checkFeatures } from "./features-check.js";
import { checkUiFeatures } from "./ui-feature-check.js";
import { checkProcess } from "./process-check.js";
import { checkPatch } from "./patch-check.js";
import { checkSecrets } from "./secret-check.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKIP_TESTS = process.argv.includes("--no-tests");

function run(command, args, { capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    });
    let output = "";
    if (capture) {
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => { output += chunk; });
      child.stderr.on("data", (chunk) => { output += chunk; });
    }
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve({ stdout: output, stderr: "" });
        return;
      }
      reject(new Error(
        `${command} ${args.join(" ")} failed` +
        ` (${signal ? "signal " + signal : "exit " + code})` +
        (output.trim() ? `\n${output.trim()}` : ""),
      ));
    });
  });
}

async function main() {
  if (!SKIP_TESTS) {
    console.log("[verify] tests");
    await run(process.execPath, ["--test", "test/**/*.test.js"]);
  } else {
    console.log("[verify] tests skipped (--no-tests)");
  }

  console.log("[verify] graph");
  const graph = await run(process.execPath, ["scripts/graph/scan.js"], { capture: true });
  const graphOut = `${graph.stdout || ""}${graph.stderr || ""}`;
  if (!graphOut.includes("[arch] clean")) {
    throw new Error("graph scan did not report [arch] clean");
  }
  for (const line of graphOut.trim().split("\n")) console.log(line);

  const registry = await checkRegistry();
  console.log(`[verify] registry ok: ${JSON.stringify(registry)}`);

  const features = await checkFeatures();
  console.log(`[verify] features ok: ${features.features} features in ${features.domains} domains`);

  const uiFeatures = await checkUiFeatures();
  console.log(`[verify] ui features ok: ${JSON.stringify(uiFeatures)}`);

  const processCheck = await checkProcess();
  console.log(`[verify] process ok: ${JSON.stringify(processCheck)}`);

  const patch = await checkPatch();
  console.log(`[verify] patch ok: ${patch.files} changed file(s)`);

  const secrets = await checkSecrets();
  console.log(`[verify] secret ok: ${secrets.files} changed file(s)`);

  console.log("[verify] ok");
}

main().catch((err) => {
  console.error(`[verify] failed: ${err.message}`);
  process.exitCode = 1;
});
