"use strict";

// Storage subdomain entry: composition code imports the store factory here,
// never from store.js directly. Domain repositories stay under repositories/.
export { createStore, Store } from "./store.js";
export { createRepositories } from "./repositories/index.js";
