#!/usr/bin/env node

"use strict";

// Patch hygiene gate: whitespace, forbidden local paths, and diff scope.
// It operates only on git metadata and file text; scripts/ stays a leaf.

import fs from "fs";
import path from "path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const FORBIDDEN = [
  /^user\//,
  /^agents\//,
  /^agent\//,
  /^data\//,
  /^log\//,
  /^node_modules\//,
  /^\.env(?:\.|$)/,
  /^harness-trace\//,
];

function git(args, options = {}) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", ...options });
}

function changedFiles() {
  const out = new Set();
  for (const args of [["diff", "--name-only"], ["diff", "--cached", "--name-only"], ["ls-files", "--others", "--exclude-standard"]]) {
    const text = git(args).trim();
    for (const line of text.split("\n")) if (line) out.add(line);
  }
  return [...out].sort();
}

export async function checkPatch({ root = ROOT } = {}) {
  const errors = [];
  for (const args of [["diff", "--check"], ["diff", "--cached", "--check"]]) {
    try {
      git(args);
    } catch (err) {
      errors.push(String(err.stdout || err.message).trim());
    }
  }

  const files = changedFiles();
  for (const file of files) {
    if (FORBIDDEN.some((pattern) => pattern.test(file))) {
      errors.push(`local/private path must not be in the patch: ${file}`);
    }
    if (!path.isAbsolute(file) && file.includes("..")) {
      errors.push(`path traversal in changed file list: ${file}`);
    }
  }

  if (errors.length) {
    throw new Error(`patch check failed:\n- ${errors.join("\n- ")}`);
  }
  return { files: files.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkPatch()
    .then((result) => console.log(`[verify] patch ok: ${result.files} changed file(s)`))
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    });
}
