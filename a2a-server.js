#!/usr/bin/env node
"use strict";

// Compatibility entry point for the old command name. It delegates to the
// independent A2A service CLI and never creates a core.
//
// docs/runtime/a2a-service.md §1.1, §15.

import { runA2AService } from "./services/a2a-run/cli.js";

runA2AService().catch((error) => {
  process.stderr.write(`[a2a] failed: ${(error && error.stack) || error}\n`);
  process.exit(1);
});
