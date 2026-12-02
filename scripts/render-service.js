#!/usr/bin/env node
"use strict";

// Render a service template to stdout. The caller decides where the result
// goes; this script never writes outside the repository.
//
//   node scripts/render-service.js services/worker-bridge/agent-bridge.service.tpl \
//     --var REPO_ROOT=/path/to/agent --var NODE_BIN=/path/to/node \
//     --var NODE_DIR=/path/to/node/dir --var USER_PATH=/usr/local/bin:/usr/bin:/bin
//
// Placeholders are @NAME@ and every name in the template must be supplied.

import fs from "node:fs";

function parseArgs(argv) {
  const positional = [];
  const vars = Object.create(null);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    let pair = null;
    if (arg === "--var") pair = argv[++i];
    else if (arg.startsWith("--var=")) pair = arg.slice("--var=".length);
    else { positional.push(arg); continue; }
    const eq = pair ? pair.indexOf("=") : -1;
    if (eq <= 0) throw new Error(`--var expects NAME=VALUE, got "${pair}"`);
    vars[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return { file: positional[0], vars };
}

function main() {
  const { file, vars } = parseArgs(process.argv.slice(2));
  if (!file) throw new Error("usage: render-service.js <template> [--var NAME=VALUE ...]");
  const template = fs.readFileSync(file, "utf8");
  const rendered = template.replace(/@([A-Z][A-Z0-9_]*)@/g, (match, name) => {
    if (!(name in vars)) throw new Error(`missing template variable: ${match}`);
    return vars[name];
  });
  process.stdout.write(rendered);
}

main();
