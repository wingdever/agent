#!/usr/bin/env node

"use strict";

// Process contract gate: the lane-opening documents must stay internally
// consistent. It does not run the tests it references; `npm test` does that.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONTRACTS = path.join(ROOT, "docs", "path", "contracts.md");
const OWNERS = path.join(ROOT, "docs", "path", "owners.md");
const TEMPLATE = path.join(ROOT, "docs", "path", "tasks", "TEMPLATE.md");
const CI = path.join(ROOT, ".github", "workflows", "verify.yml");

function read(file) {
  return fs.readFileSync(file, "utf8");
}

export function checkProcess() {
  const contracts = read(CONTRACTS);
  const ids = [...contracts.matchAll(/^\| C([0-8])[^|]*\|/gm)].map((match) => Number(match[1]));
  const expected = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  if (ids.length !== expected.length || ids.some((id, i) => id !== expected[i])) {
    throw new Error("docs/path/contracts.md must contain one C0-C8 row in order");
  }

  const testRefs = [...new Set([...contracts.matchAll(/`(test\/[A-Za-z0-9_./-]+\.js)`/g)].map((match) => match[1]))];
  for (const ref of testRefs) {
    if (!fs.existsSync(path.join(ROOT, ref))) {
      throw new Error(`docs/path/contracts.md references missing test ${ref}`);
    }
  }

  const owners = read(OWNERS);
  const lanes = [...owners.matchAll(/^\| ([A-G]) [^|]*\|/gm)].map((match) => match[1]);
  if (lanes.join("") !== "ABCDEFG") {
    throw new Error("docs/path/owners.md must contain lanes A-G in order");
  }
  for (const marker of ["Shared single-writer zones", "## Rules", "Before opening a lane"]) {
    if (!owners.includes(marker)) throw new Error(`docs/path/owners.md missing section: ${marker}`);
  }

  const template = read(TEMPLATE);
  for (const marker of [
    "## Ownership",
    "## Scope",
    "- path set:",
    "- shared single-writer files:",
    "## Integration request",
    "## Acceptance",
    "## Verification",
    "## Rollback",
    "explicit non-goals:",
  ]) {
    if (!template.includes(marker)) throw new Error(`docs/path/tasks/TEMPLATE.md missing: ${marker}`);
  }

  const ci = read(CI);
  for (const marker of ["pull_request", "push:", "pnpm run verify"]) {
    if (!ci.includes(marker)) throw new Error(`.github/workflows/verify.yml missing: ${marker}`);
  }

  return { contracts: ids.length, tests: testRefs.length, lanes: lanes.length, taskTemplate: "ok", ci: "ok" };
}
