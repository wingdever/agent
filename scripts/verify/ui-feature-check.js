#!/usr/bin/env node

"use strict";

// Merge gate for the UI feature registry: every declared view has a left-nav
// entry, and every init/boot hook is implemented by a ui/web script.

import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const UI = path.join(ROOT, "ui", "web");

function read(file) {
  return fs.readFileSync(path.join(UI, file), "utf8");
}

function assertUnique(values, label) {
  const seen = new Set();
  for (const value of values) {
    if (!value || typeof value !== "string") throw new Error(`${label}: empty or non-string entry`);
    if (seen.has(value)) throw new Error(`${label}: duplicate "${value}"`);
    seen.add(value);
  }
}

export function checkUiFeatures() {
  const source = read("features.js");
  const sandbox = { window: {} };
  vm.runInNewContext(source, sandbox, { filename: "ui/web/features.js" });
  const registry = sandbox.window.AppFeatures;
  if (!registry) throw new Error("features.js did not define window.AppFeatures");
  for (const key of ["views", "init", "boot"]) {
    if (!Array.isArray(registry[key])) throw new Error(`AppFeatures.${key} must be an array`);
  }

  const viewNames = registry.views.map((view) => view && view.name);
  assertUnique(viewNames, "AppFeatures.views");
  for (const view of registry.views) {
    if (view && view.script && !fs.existsSync(path.join(UI, view.script))) {
      throw new Error(`view "${view.name}" declares missing script "${view.script}"`);
    }
  }
  const html = read("index.html");
  for (const name of viewNames) {
    if (!html.includes(`data-view="${name}"`)) {
      throw new Error(`view "${name}" has no data-view entry in ui/web/index.html`);
    }
  }

  const hooks = registry.init.concat(registry.boot);
  assertUnique(hooks, "AppFeatures hooks");
  const files = fs.readdirSync(UI).filter((file) => file.endsWith(".js") && file !== "features.js");
  const code = files.map((file) => read(file)).join("\n");
  for (const hook of hooks) {
    const pattern = new RegExp(`App\\.${hook.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=`);
    if (!pattern.test(code)) throw new Error(`hook App.${hook} is declared but not implemented under ui/web/`);
  }

  const featuresAt = html.indexOf('<script src="features.js"></script>');
  const appAt = html.indexOf('<script src="app.js"></script>');
  if (featuresAt < 0 || appAt < 0 || featuresAt > appAt) {
    throw new Error("ui/web/index.html must load features.js before app.js");
  }

  return { views: viewNames.length, init: registry.init.length, boot: registry.boot.length };
}
