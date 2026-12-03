"use strict";

// Architecture rule evaluation for the file-level dependency graph.
//
// Rules live in arch-rules.json as data: each rule names the files it applies
// to, the files it forbids, and per-file exceptions. Selectors may be written
// as a path glob ("core/**", "launcher.js") or as a layer name ("core",
// "ui-web"), which expands to that layer's path prefixes. This module only
// turns a rule set plus the scanned graph into a violation list; it never
// edits code.

import fs from "fs";
import path from "path";
import { fileURLToPath as __fileURLToPath } from "node:url";
import { dirname as __pathDirname } from "node:path";
const __dirname = __pathDirname(__fileURLToPath(import.meta.url));


const RULES_FILE = path.join(__dirname, "arch-rules.json");

// Compile a path glob with `**` (any number of segments) and `*` (one segment).
function globToRegExp(glob) {
  const body = glob
    .split("")
    .map((ch) => (ch === "*" ? "\u0000" : ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&")))
    .join("")
    .replace(/\u0000\u0000\//g, "(?:.*/)?")
    .replace(/\u0000\u0000/g, ".*")
    .replace(/\u0000/g, "[^/]*");
  return new RegExp("^" + body + "$");
}

// A selector is either a layer name from the mapping or a path glob.
function selectorToRegExps(selector, layerMapping) {
  const byLayer = layerMapping.filter((m) => m.layer === selector);
  if (byLayer.length) {
    return byLayer.map((m) => (m.prefix.endsWith("/") ? globToRegExp(m.prefix + "**") : globToRegExp(m.prefix)));
  }
  return [globToRegExp(selector)];
}

function compileSelectors(selectors, layerMapping) {
  return (selectors || []).flatMap((s) => selectorToRegExps(s, layerMapping));
}

function matchesAny(regExps, id) {
  return regExps.some((re) => re.test(id));
}

function readArchRules() {
  return JSON.parse(fs.readFileSync(RULES_FILE, "utf8"));
}

// Assign a layer to a file path, first matching prefix wins.
function layerFor(layerMapping, id) {
  for (const { layer, prefix } of layerMapping) {
    if (prefix.endsWith("/") ? id.startsWith(prefix) : id === prefix) return layer;
  }
  return "other";
}

// Evaluate every rule against the graph.
// Returns { violations, cycles, summary }.
function evaluateRules(graph, rulesDoc) {
  const layerMapping = (rulesDoc.layers && rulesDoc.layers.mapping) || [];
  const rules = rulesDoc.rules || [];
  const layerOf = (id) => layerFor(layerMapping, id);

  const violations = [];
  for (const rule of rules) {
    const fromRes = compileSelectors(rule.from, layerMapping);
    const denyRes = compileSelectors(rule.deny, layerMapping);
    const allowFiles = rule.allow || [];
    for (const edge of graph.edges) {
      if (!matchesAny(fromRes, edge.from)) continue;
      if (!matchesAny(denyRes, edge.to)) continue;
      if (allowFiles.includes(edge.from)) continue;
      violations.push({
        rule: rule.id,
        severity: rule.severity || "error",
        description: rule.description,
        from: edge.from,
        to: edge.to,
        fromLayer: layerOf(edge.from),
        toLayer: layerOf(edge.to),
        kind: edge.kind,
        reason: edge.kind === "dynamic" ? "runtime rule " + (edge.rule || "") : edge.kind,
        candidate: (rule.candidateFacilities || []).includes(edge.to) || undefined,
      });
    }
  }

  const cycles = findCycles(graph.nodes.map((n) => n.id), graph.edges, rulesDoc.cycles);
  if (rulesDoc.coreDomains) {
    violations.push(...coreDomainViolations(graph, rulesDoc.coreDomains));
  }
  if (rulesDoc.coreRoot) {
    violations.push(...coreRootViolations(graph.edges, rulesDoc.coreRoot));
  }
  if (rulesDoc.coreRuntime) {
    violations.push(...coreRuntimeViolations(graph.edges, rulesDoc.coreRuntime));
  }
  if (rulesDoc.portDomains) {
    violations.push(...portDomainViolations(graph.edges, rulesDoc.portDomains));
  }
  const summary = {
    error: violations.filter((v) => v.severity === "error").length,
    warn: violations.filter((v) => v.severity === "warn").length + cycles.length,
    cycles: cycles.length,
    rules: rules.length
      + (rulesDoc.coreDomains ? 1 : 0)
      + (rulesDoc.coreRoot ? 1 : 0)
      + (rulesDoc.coreRuntime ? 1 : 0)
      + (rulesDoc.portDomains ? 1 : 0),
  };
  return { violations: violations.sort(sortViolations), cycles, summary };
}

// Cross-subdomain references inside core/ must target the other subdomain's
// index.js. Only paths under core/<domain>/ count; root modules such as
// core/compaction.js are not a subdomain and keep their existing edges.
function coreDomainViolations(graph, cfg) {
  const entry = cfg.entry || "index.js";
  const allow = new Set((cfg.allow || []).map((pair) => pair.join("\u0000")));
  const out = [];

  // Every top-level core directory is a subdomain and must expose an entry.
  const ids = new Set(graph.nodes.map((n) => n.id));
  const domains = new Set();
  for (const id of ids) {
    const parts = id.split("/");
    if (parts[0] === "core" && parts.length >= 3) domains.add(parts[1]);
  }
  for (const domain of domains) {
    if (ids.has(`core/${domain}/${entry}`)) continue;
    out.push({
      rule: "core-domain-public-api",
      severity: cfg.severity || "error",
      description: "every core subdomain must expose an index.js entry.",
      from: `core/${domain}/`,
      to: `core/${domain}/${entry}`,
      fromLayer: "core",
      toLayer: "core",
      kind: "missing",
      reason: "missing subdomain entry",
    });
  }

  for (const edge of graph.edges) {
    const from = edge.from.split("/");
    const to = edge.to.split("/");
    if (from[0] !== "core" || to[0] !== "core" || from.length < 3 || to.length < 3) continue;
    const fromDomain = from[1];
    const toDomain = to[1];
    if (fromDomain === toDomain) continue;
    if (edge.to === `core/${toDomain}/${entry}`) continue;
    if (allow.has(`${edge.from}\u0000${edge.to}`)) continue;
    out.push({
      rule: "core-domain-public-api",
      severity: cfg.severity || "error",
      description: "core subdomains only call each other through <domain>/index.js; this edge reaches an internal file.",
      from: edge.from,
      to: edge.to,
      fromLayer: "core",
      toLayer: "core",
      kind: edge.kind,
      reason: edge.kind === "dynamic" ? "runtime rule " + (edge.rule || "") : edge.kind,
    });
  }
  return out;
}

// Root-level core modules are shared contracts, not domain insiders. Apart from
// core/index.js (the composition root), a root module reaches a subdomain only
// through its index.js.
function coreRootViolations(edges, cfg) {
  const entry = cfg.entry || "index.js";
  const compositionRoot = cfg.compositionRoot || "core/index.js";
  const allow = new Set((cfg.allow || []).map((pair) => pair.join("\u0000")));
  const out = [];
  for (const edge of edges) {
    const from = edge.from.split("/");
    const to = edge.to.split("/");
    if (from[0] !== "core" || from.length !== 2 || to[0] !== "core" || to.length < 3) continue;
    if (edge.from === compositionRoot) continue;
    if (edge.to === `core/${to[1]}/${entry}`) continue;
    if (allow.has(`${edge.from}\u0000${edge.to}`)) continue;
    out.push({
      rule: "core-root-public-api",
      severity: cfg.severity || "error",
      description: "root core modules only reach subdomains through <domain>/index.js; this edge reaches an internal file.",
      from: edge.from,
      to: edge.to,
      fromLayer: "core",
      toLayer: "core",
      kind: edge.kind,
      reason: edge.kind === "dynamic" ? "runtime rule " + (edge.rule || "") : edge.kind,
    });
  }
  return out;
}

// core/index.js is terminal: nothing inside core imports it back. Runtime
// modules form the composition layer; only other runtime modules may depend
// on them. Subdomains and root-level shared contracts must receive them from
// the composition root instead.
function coreRuntimeViolations(edges, cfg) {
  const compositionRoot = cfg.compositionRoot || "core/index.js";
  const runtimeModules = new Set(cfg.runtimeModules || []);
  const out = [];
  for (const edge of edges) {
    const from = edge.from.split("/");
    if (from[0] !== "core") continue;
    const importsCompositionRoot = edge.to === compositionRoot;
    const fromCompositionLayer =
      edge.from === compositionRoot || runtimeModules.has(edge.from);
    const importsRuntime = !fromCompositionLayer && runtimeModules.has(edge.to);
    if (!importsCompositionRoot && !importsRuntime) continue;
    out.push({
      rule: "core-runtime-boundary",
      severity: cfg.severity || "error",
      description: importsCompositionRoot
        ? "core/index.js is the terminal composition root; no core module may import it back."
        : "only runtime modules may import runtime modules; subdomains and shared contracts must receive them from the composition root.",
      from: edge.from,
      to: edge.to,
      fromLayer: "core",
      toLayer: "core",
      kind: edge.kind,
      reason: edge.kind === "dynamic" ? "runtime rule " + (edge.rule || "") : edge.kind,
    });
  }
  return out;
}

// Port subdomains are inward-facing adapters: only declared accessors may
// enter them, and only through <domain>/index.js. Same-domain edges stay free
// and ports keep the usual outward dependencies on other domains.
function portDomainViolations(edges, cfg) {
  const entry = cfg.entry || "index.js";
  const severity = cfg.severity || "error";
  const out = [];
  for (const port of cfg.ports || []) {
    const prefix = `core/${port.domain}/`;
    const accessors = compileSelectors(port.accessors || [], []);
    for (const edge of edges) {
      if (!edge.to.startsWith(prefix)) continue;
      const from = edge.from.split("/");
      if (from[0] === "core" && from[1] === port.domain) continue;
      if (matchesAny(accessors, edge.from) && edge.to === `${prefix}${entry}`) continue;
      out.push({
        rule: "core-port-boundary",
        severity,
        description: port.description || `core/${port.domain}/ is a port; only declared accessors may enter through ${entry}.`,
        from: edge.from,
        to: edge.to,
        fromLayer: "core",
        toLayer: "core",
        kind: edge.kind,
        reason: edge.kind === "dynamic" ? "runtime rule " + (edge.rule || "") : edge.kind,
      });
    }
  }
  return out;
}

function sortViolations(a, b) {
  if (a.severity !== b.severity) return a.severity === "error" ? -1 : 1;
  if (a.rule !== b.rule) return a.rule < b.rule ? -1 : 1;
  if (a.from !== b.from) return a.from < b.from ? -1 : 1;
  return a.to < b.to ? -1 : a.to > b.to ? 1 : 0;
}

// Strongly connected components (Tarjan) over static edges only: runtime
// rules describe slot loading, not a source-level cycle.
function findCycles(nodeIds, edges, cycleCfg) {
  const adj = new Map(nodeIds.map((id) => [id, []]));
  for (const e of edges) {
    if (e.kind === "dynamic") continue;
    if (adj.has(e.from) && adj.has(e.to)) adj.get(e.from).push(e.to);
  }
  const ignore = (cycleCfg && cycleCfg.ignore) || [];

  let index = 0;
  const indices = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];

  function strongConnect(v) {
    indices.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v)) {
      if (!indices.has(w)) {
        strongConnect(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), indices.get(w)));
      }
    }
    if (low.get(v) === indices.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1) sccs.push(comp.sort());
    }
  }

  for (const id of nodeIds) if (!indices.has(id)) strongConnect(id);

  return sccs
    .filter((comp) => {
      const members = new Set(comp);
      return !ignore.some((pair) => pair.length >= comp.length && pair.every((p) => members.has(p)));
    })
    .map((members) => ({
      rule: "no-static-cycles",
      severity: (cycleCfg && cycleCfg.severity) || "warn",
      members,
      description: "Static dependency cycle; review whether the modules should be split or the cycle is intentional.",
    }));
}

const __exports = { readArchRules, evaluateRules, globToRegExp, layerFor };
export { readArchRules, evaluateRules, globToRegExp, layerFor };
export default __exports;
