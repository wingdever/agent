"use strict";

// Legacy standalone/direct A2A adapter. Production A2A now lives in
// lib/a2a-service (service) and core/a2a/listen.js (core consumer). This
// re-export keeps the old in-process path available to tests and embeddings.
//
// docs/runtime/a2a-service.md §1.1, §15.

export * from "./direct.js";
export { default } from "./direct.js";
