"use strict";

// Contract vectors shared with mobile-agent (agent-specs/fixtures): every case
// must still hold for agent, which is where the expected values came from.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "node:url";
import { formatSearchOutput, mergeSearchResults, parseSearchArgs } from "../../tools/web/lib/search.js";
import { renderFetchOutput } from "../../tools/web/lib/render.js";
import { classifyContentType, validateFetchUrl } from "../../tools/web/lib/policy.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const specsDir = process.env.AGENT_SPECS_DIR || path.resolve(here, "../../../agent-specs");

// tools.definition: the shape both sides must declare alike (descriptions are free).
const strip = (v) => Array.isArray(v) ? v.map(strip) : v && typeof v === "object"
  ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== "description").map(([k, x]) => [k, strip(x)])) : v;
function toolDefinition(name) {
  const group = name.split("_")[0];
  const r = JSON.parse(fs.readFileSync(path.resolve(here, `../../tools/${group}/${name}/registry.json`), "utf8"));
  return { name: r.name, mode: r.mode, group: r.group, requires: r.requires ?? [], parameters: strip(r.parameters) };
}

const OPS = {
  "tools.definition": (input) => toolDefinition(input),
  "web.formatSearch": (input) => formatSearchOutput(input),
  "web.mergeSearch": (input) => mergeSearchResults(input.queries, input.results, input.maxResults),
  "web.parseQueries": (input) => parseSearchArgs(input),
  "web.renderFetch": (input) => renderFetchOutput(
    { url: input.url, statusCode: input.statusCode, body: input.body, truncated: input.truncated },
    input.maxOutputChars,
  ).text,
  "web.validateUrl": (input) => (validateFetchUrl(input), "ok"),
  "web.classifyContentType": (input) => classifyContentType(input) ?? null,
};

for (const rel of ["fixtures/v1/tools/web.json", "fixtures/v1/tools/definitions.json"]) {
  const file = path.join(specsDir, rel);
  const doc = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
  test("agent-specs " + rel, { skip: doc ? false : "agent-specs not found at " + specsDir + " (set AGENT_SPECS_DIR)" }, async (t) => {
    for (const c of doc.cases) {
      await t.test(c.op + ": " + c.name, () => {
        const op = OPS[c.op];
        assert.ok(op, "unknown op " + c.op);
        if ("error" in c) assert.throws(() => op(c.input), (e) => e.message === c.error);
        else assert.deepStrictEqual(op(c.input), c.output);
      });
    }
  });
}
