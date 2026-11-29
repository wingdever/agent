#!/usr/bin/env node

"use strict";

// High-confidence secret scan over changed files. It intentionally avoids
// generic "token =" matches so normal code and docs do not produce noise.

import fs from "fs";
import path from "path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MAX_BYTES = 1024 * 1024;
const PATTERNS = [
  { name: "private-key", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "openai-key", re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/ },
  { name: "github-pat", re: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/ },
  { name: "gitlab-token", re: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { name: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/ },
  { name: "aws-key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "google-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "literal-secret", re: /(?:appSecret|clientSecret|refreshToken|apiKey)\s*[:=]\s*["'][A-Za-z0-9_\-./+]{24,}["']/ },
];

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });
}

function changedFiles() {
  const out = new Set();
  for (const args of [["diff", "--name-only"], ["diff", "--cached", "--name-only"], ["ls-files", "--others", "--exclude-standard"]]) {
    const text = git(args).trim();
    for (const line of text.split("\n")) if (line) out.add(line);
  }
  return [...out].sort();
}

function isText(file) {
  if (!fs.existsSync(file)) return false;
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) return false;
  const sample = fs.readFileSync(file).subarray(0, 4096);
  return !sample.includes(0);
}

export async function checkSecrets({ root = ROOT } = {}) {
  const errors = [];
  for (const rel of changedFiles()) {
    const file = path.join(root, rel);
    if (!isText(file)) continue;
    const text = fs.readFileSync(file, "utf8");
    for (const pattern of PATTERNS) {
      const match = text.match(pattern.re);
      if (match) errors.push(`${rel}: ${pattern.name} pattern matched (${match[0].slice(0, 12)}…)`);
    }
  }

  if (errors.length) {
    throw new Error(`secret check failed:\n- ${errors.join("\n- ")}`);
  }
  return { files: changedFiles().length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkSecrets()
    .then((result) => console.log(`[verify] secret ok: ${result.files} changed file(s)`))
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    });
}
