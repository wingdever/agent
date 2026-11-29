#!/usr/bin/env node

"use strict";

// Feature list index generator.
//
// Source of truth is docs/path/features/<domain>.json. The aggregate
// docs/path/feature_list.json exists for readers and older links; it is never
// edited by hand. `--check` fails when the aggregate is stale.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SOURCE_DIR = path.join(ROOT, "docs", "path", "features");
const OUTPUT = path.join(ROOT, "docs", "path", "feature_list.json");
const DOMAIN_ORDER = ["core-runtime", "tools", "orchestration", "policy-storage", "ui", "quality"];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function buildIndex({ root = ROOT } = {}) {
  const sourceDir = path.join(root, "docs", "path", "features");
  const manifest = readJson(path.join(sourceDir, "manifest.json"));
  const domains = [];
  const features = [];
  const ids = new Set();

  for (const domain of DOMAIN_ORDER) {
    const file = path.join(sourceDir, `${domain}.json`);
    const data = readJson(file);
    if (data.domain !== domain) throw new Error(`${file}: domain is "${data.domain}", expected "${domain}"`);
    if (!Array.isArray(data.features)) throw new Error(`${file}: features must be an array`);
    for (const feature of data.features) {
      if (!feature || typeof feature.id !== "string" || !feature.id) {
        throw new Error(`${file}: every feature needs a non-empty id`);
      }
      if (ids.has(feature.id)) throw new Error(`${file}: duplicate feature id "${feature.id}"`);
      ids.add(feature.id);
      features.push(feature);
    }
    domains.push({
      domain,
      file: `docs/path/features/${domain}.json`,
      description: data.description || "",
      count: data.features.length,
    });
  }

  return {
    project: manifest.project,
    description: manifest.description,
    generatedFrom: "docs/path/features/*.json",
    domains,
    features,
  };
}

export function serialize(index) {
  return JSON.stringify(index, null, 2) + "\n";
}

function main() {
  const index = buildIndex();
  const expected = serialize(index);
  const check = process.argv.includes("--check");
  if (check) {
    let actual = "";
    try { actual = fs.readFileSync(OUTPUT, "utf8"); } catch (_) {}
    if (actual !== expected) {
      console.error("[features] stale: docs/path/feature_list.json does not match docs/path/features/*.json");
      process.exitCode = 1;
      return;
    }
    console.log(`[features] ok: ${index.features.length} features in ${index.domains.length} domains`);
    return;
  }
  fs.writeFileSync(OUTPUT, expected);
  console.log(`[features] wrote ${path.relative(ROOT, OUTPUT)}: ${index.features.length} features in ${index.domains.length} domains`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
