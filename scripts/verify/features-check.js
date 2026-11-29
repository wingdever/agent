#!/usr/bin/env node

"use strict";

// Merge gate for docs/path/feature_list.json: the aggregate must be exactly
// what the domain source files generate.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { buildIndex, serialize } from "../docs/features-index.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export function checkFeatures() {
  const file = path.join(ROOT, "docs", "path", "feature_list.json");
  const expected = serialize(buildIndex());
  let actual = "";
  try { actual = fs.readFileSync(file, "utf8"); } catch (_) {}
  if (actual !== expected) {
    throw new Error("docs/path/feature_list.json is stale; run `npm run features`");
  }
  const index = buildIndex();
  return { features: index.features.length, domains: index.domains.length };
}
