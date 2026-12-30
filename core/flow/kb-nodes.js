"use strict";

// kb-tree specific flow nodes.
//
// Both nodes operate inside the flow's `workdir` (the kb-tree checkout) and
// speak the kb-tree CLI/file contract directly, without shell interpolation.
// Paths coming from model output are constrained to stay under `ctx.cwd`.

import fs from "fs/promises";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { render } from "./templating.js";

const execFileAsync = promisify(execFile);

const AUTO_MODES = { hit: "questions", knowledge: "knowledge", mystery: "mysteries" };

const DEFAULT_RETRIEVE_SYSTEM = [
  "你是知识库树状检索器。知识库以树组织：先调用 kb_roots 了解各树根，再用 kb_children 沿相关分支逐层下探，并用 kb_search 做关键词召回作为补充；用 kb_read 读取候选节点正文（必要时按 section 只读相关小节）确认能否回答用户问题。",
  "关键词召回与树路径下探可以灵活结合，由你自行判断下探到哪一层、选哪些分支、何时已收集足够知识点。",
  "确定完成检索时必须调用 kb_finish 提交结构化摘要：q、keywords、pointPaths（涉及节点路径清单）、path（主命中节点路径）、section、writeKeywords（描述该命中知识点小节的检索关键词）、topPath。不要输出最终回答文本。",
].join("\n");

const KB_TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "kb_roots",
      description: "List all tree roots with title, description, keywords and child count.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "kb_children",
      description: "List one level of child nodes under a known node path.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Known node path, e.g. strees/agent-dev" } },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "kb_search",
      description: "Keyword/FTS recall over the kb-tree index; returns ranked node paths and matched sections.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query or keywords" },
          top: { type: "integer", description: "Number of results, 1-10 (default 5)" },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "kb_read",
      description: "Read a known node's markdown body, optionally restricted to one section heading.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Known node path" },
          section: { type: "string", description: "Optional section heading" },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "kb_finish",
      description: "Signal that retrieval is complete and submit the structured retrieval summary.",
      parameters: {
        type: "object",
        properties: {
          q: { type: "string" },
          keywords: { type: "array", items: { type: "string" } },
          pointPaths: { type: "array", items: { type: "string" } },
          path: { type: "string" },
          section: { type: "string" },
          writeKeywords: { type: "array", items: { type: "string" } },
          topPath: { type: "string" },
        },
        required: ["q", "keywords", "pointPaths", "path", "section", "writeKeywords", "topPath"],
        additionalProperties: false,
      },
    },
  },
];

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireCwd(ctx) {
  const cwd = ctx && ctx.cwd;
  if (!cwd) throw new Error("kb node: flow workdir is not configured");
  return path.resolve(cwd);
}

function resolveUnder(root, rel) {
  const text = String(rel == null ? "" : rel).trim();
  if (!text || path.isAbsolute(text) || text.includes("\\")) {
    throw new Error(`kb node: invalid relative path "${text}"`);
  }
  const segments = text.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new Error(`kb node: invalid relative path "${text}"`);
  }
  const resolved = path.resolve(root, ...segments);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`kb node: path escapes workdir "${text}"`);
  }
  return resolved;
}

async function nodeMdPath(nodeDir) {
  const named = path.join(nodeDir, path.basename(nodeDir) + ".md");
  try {
    await fs.access(named);
    return named;
  } catch (_) {
    // Fall back to the first markdown file, matching kb_index.node_md().
  }
  try {
    const entries = (await fs.readdir(nodeDir)).filter((name) => name.endsWith(".md")).sort();
    return entries.length ? path.join(nodeDir, entries[0]) : null;
  } catch (_) {
    return null;
  }
}

function asKeywords(value) {
  if (Array.isArray(value)) return value.map((x) => String(x).trim()).filter(Boolean);
  if (typeof value !== "string") return [];
  const text = value.trim();
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return asKeywords(parsed);
    } catch (_) { /* treat as a plain phrase */ }
  }
  return text.split(/[\s,，、]+/).map((x) => x.trim()).filter(Boolean);
}

function mergedKeywords(...sources) {
  const result = [];
  const seen = new Set();
  for (const source of sources) {
    for (const word of asKeywords(source)) {
      if (!seen.has(word)) {
        seen.add(word);
        result.push(word);
      }
    }
  }
  return result;
}

function hitFromKeywordFile(results, relPrefix) {
  if (!Array.isArray(results) || results.length === 0) return false;
  const normalized = String(relPrefix || "").replace(/\/+$/, "");
  const match = results.find((item) => isObject(item) && String(item.path || "").replace(/\/+$/, "") === normalized);
  return !!(match && match.keyword_hit === true);
}

async function runKbQuery(input, data, ctx) {
  const cwd = requireCwd(ctx);
  const base = isObject(input) ? input : {};
  let keywords = data.keywords ? render(String(data.keywords), input) : base.keywords;
  keywords = asKeywords(keywords);
  if (keywords.length === 0) {
    keywords = asKeywords(base.q);
  }
  if (keywords.length === 0) throw new Error("kb-query node: keywords or q is required");

  const top = data.top == null ? 3 : Number(data.top);
  if (!Number.isInteger(top) || top < 1) throw new Error("kb-query node: top must be a positive integer");

  let stdout;
  try {
    const result = await execFileAsync(
      "python3",
      ["tools/kb-index/query.py", keywords.join(" "), "--top", String(top), "--json"],
      { cwd, maxBuffer: 4 * 1024 * 1024 },
    );
    stdout = result.stdout;
  } catch (error) {
    throw new Error(`kb-query node: query.py failed — ${(error.stderr || error.message || "").trim()}`);
  }
  let results;
  try {
    results = JSON.parse(stdout.trim());
  } catch (error) {
    throw new Error("kb-query node: cannot parse query.py output — " + error.message);
  }
  if (!Array.isArray(results)) throw new Error("kb-query node: query.py did not return an array");

  const topResult = results[0] || null;
  let topContent = "";
  if (topResult && topResult.path) {
    const md = await nodeMdPath(resolveUnder(cwd, topResult.path));
    if (md) topContent = await fs.readFile(md, "utf8");
  }
  return {
    port: "out",
    output: {
      ...base,
      q: typeof base.q === "string" && base.q.trim() ? base.q : keywords.join(" "),
      keywords,
      results,
      topPath: topResult ? topResult.path : null,
      topSection: topResult ? String(topResult.matched_section || "") : "",
      topContent,
    },
  };
}

async function runKbCli(cwd, script, args) {
  let stdout;
  try {
    const result = await execFileAsync("python3", [script, ...args], {
      cwd,
      maxBuffer: 8 * 1024 * 1024,
    });
    stdout = result.stdout;
  } catch (error) {
    throw new Error((error.stderr || error.message || "kb cli failed").trim());
  }
  return JSON.parse(stdout.trim());
}

async function knownPaths(cwd) {
  let doc;
  try {
    doc = JSON.parse(await fs.readFile(path.join(cwd, "index/trees.json"), "utf8"));
  } catch (_) {
    return null;
  }
  const known = new Set();
  const stack = Array.isArray(doc.roots) ? doc.roots.slice() : [];
  while (stack.length) {
    const node = stack.pop();
    if (node && node.path) known.add(node.path);
    if (node && Array.isArray(node.children)) stack.push(...node.children);
  }
  return known;
}

function sanitizeRelPath(cwd, rel, known) {
  const text = String(rel == null ? "" : rel).trim();
  if (!text) return "";
  let normalized;
  try {
    normalized = path.relative(cwd, resolveUnder(cwd, text)).split(path.sep).join("/");
  } catch (_) {
    return "";
  }
  if (known && !known.has(normalized)) return "";
  return normalized;
}

function requireToolString(args, key) {
  const value = args && args[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`kb tool: "${key}" is required`);
  }
  return value.trim();
}

async function executeKbTool(cwd, name, args, state, known) {
  if (name === "kb_roots") {
    return { roots: await runKbCli(cwd, "tools/kb-index/explore.py", ["roots"]) };
  }
  if (name === "kb_children") {
    const target = requireToolString(args, "path");
    resolveUnder(cwd, target);
    return await runKbCli(cwd, "tools/kb-index/explore.py", ["children", target]);
  }
  if (name === "kb_search") {
    const query = requireToolString(args, "query");
    const top = Math.max(1, Math.min(10, args.top == null ? 5 : Number(args.top) || 5));
    const results = await runKbCli(cwd, "tools/kb-index/query.py", [query, "--top", String(top), "--json"]);
    if (!Array.isArray(results)) throw new Error("kb tool: kb_search did not return an array");
    for (const item of results) {
      if (!isObject(item) || !item.path) continue;
      const prev = state.results.get(item.path);
      if (!prev || Number(item.score || 0) > Number(prev.score || 0)) {
        state.results.set(item.path, item);
      }
    }
    return { results };
  }
  if (name === "kb_read") {
    const target = requireToolString(args, "path");
    resolveUnder(cwd, target);
    const cliArgs = ["read", target];
    if (typeof args.section === "string" && args.section.trim()) {
      cliArgs.push("--section", args.section.trim());
    }
    const out = await runKbCli(cwd, "tools/kb-index/explore.py", cliArgs);
    if (typeof out.content === "string") {
      if (!args.section || !state.reads.has(out.path)) state.reads.set(out.path, out.content);
      if (!state.readPaths.includes(out.path)) state.readPaths.push(out.path);
    }
    return out;
  }
  throw new Error(`kb tool: unknown tool "${name}"`);
}

async function runKbRetrieve(input, data, ctx) {
  const cwd = requireCwd(ctx);
  if (!ctx.stream) throw new Error("kb-retrieve node: model stream is required");
  if (!ctx.appendChain) throw new Error("kb-retrieve node: message chain is required");
  const base = isObject(input) ? input : {};
  const system = data.system ? render(String(data.system), input) : DEFAULT_RETRIEVE_SYSTEM;
  const prompt = data.prompt
    ? render(String(data.prompt), input)
    : `用户问题：${String(base.q || "").trim()}`;
  const maxRounds = Math.max(1, Math.min(20, Number(data.maxRounds) || 8));
  const maxToolCalls = Math.max(1, Math.min(40, Number(data.maxToolCalls) || 16));
  const maxTokens = data.maxTokens == null ? 2048 : Number(data.maxTokens);
  const target = ctx.resolveTarget(data);
  const known = await knownPaths(cwd);
  const state = { results: new Map(), reads: new Map(), readPaths: [], summary: null };

  // The loop lives entirely on the foreground message chain so later llm
  // nodes share the exact prefix (including every knowledge body read here).
  await ctx.appendChain({ role: "system", content: system });
  await ctx.appendChain({ role: "user", content: prompt });

  let rounds = 0;
  let toolCalls = 0;
  let truncated = false;
  let lastError = null;

  while (rounds < maxRounds) {
    rounds += 1;
    let response;
    try {
      response = await ctx.stream({ messages: [], target, maxTokens, toolDefs: KB_TOOL_DEFS });
    } catch (error) {
      lastError = (error && error.message) || String(error);
      truncated = true;
      break;
    }
    const calls = Array.isArray(response.tool_calls) ? response.tool_calls : [];
    if (calls.length === 0) {
      truncated = true;
      break;
    }
    let finished = false;
    for (const tc of calls) {
      if (toolCalls >= maxToolCalls) {
        truncated = true;
        break;
      }
      toolCalls += 1;
      const name = tc && tc.function && tc.function.name ? tc.function.name : "";
      let args = {};
      try {
        const raw = tc && tc.function && tc.function.arguments;
        if (raw) args = JSON.parse(raw);
      } catch (_) {
        lastError = `kb-retrieve node: invalid arguments for "${name}"`;
        args = {};
      }
      if (!isObject(args)) args = {};
      let result;
      if (name === "kb_finish") {
        state.summary = args;
        result = { ok: true };
        finished = true;
      } else {
        try {
          result = await executeKbTool(cwd, name, args, state, known);
        } catch (error) {
          lastError = (error && error.message) || String(error);
          result = { error: lastError };
        }
      }
      await ctx.appendChain({
        role: "tool",
        tool_call_id: tc && tc.id ? tc.id : `call-${toolCalls}`,
        content: JSON.stringify(result),
      });
      if (finished || truncated) break;
    }
    if (finished || truncated) break;
  }
  if (rounds >= maxRounds && !state.summary) truncated = true;

  const summary = state.summary || {};
  const outQ = String(summary.q || base.q || "").trim();
  const keywords = mergedKeywords(summary.keywords, base.keywords);
  const pointPaths = [...new Set(asKeywords(summary.pointPaths)
    .map((item) => sanitizeRelPath(cwd, item, known))
    .filter(Boolean))];
  const topPath = sanitizeRelPath(cwd, summary.topPath || summary.path, known)
    || (state.results.size ? [...state.results.keys()][0] : null);
  const pathField = sanitizeRelPath(cwd, summary.path, known) || topPath || "";
  const section = String(summary.section || "").trim();
  const writeKeywords = asKeywords(summary.writeKeywords);
  const results = [...state.results.values()]
    .sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
  let topContent = topPath ? state.reads.get(topPath) || "" : "";
  if (!topContent && topPath) {
    try {
      const md = await nodeMdPath(resolveUnder(cwd, topPath));
      if (md) topContent = await fs.readFile(md, "utf8");
    } catch (_) { /* leave topContent empty */ }
  }
  const topSection = section
    || (results.find((item) => item.path === topPath) || {}).matched_section
    || "";

  return {
    port: "out",
    output: {
      ...base,
      q: outQ,
      keywords,
      pointPaths,
      path: pathField,
      section,
      writeKeywords,
      topPath,
      topSection,
      topContent,
      results,
      readPaths: state.readPaths,
      truncated,
      ...(lastError ? { retrieveError: lastError } : {}),
    },
  };
}

async function appendJsonl(absPath, entry, keyFn) {
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  let lines = [];
  try {
    lines = (await fs.readFile(absPath, "utf8")).split("\n").filter((line) => line.trim());
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const key = keyFn(entry);
  for (const line of lines) {
    try {
      if (keyFn(JSON.parse(line)) === key) return false;
    } catch (_) { /* ignore malformed existing lines */ }
  }
  lines.push(JSON.stringify(entry));
  await fs.writeFile(absPath, lines.join("\n") + "\n", "utf8");
  return true;
}

async function mergeKeywordsJsonl(absPath, keywords, section) {
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  let lines = [];
  try {
    lines = (await fs.readFile(absPath, "utf8")).split("\n").filter((line) => line.trim());
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const out = [];
  let merged = false;
  let changed = false;
  for (const line of lines) {
    let item;
    try { item = JSON.parse(line); } catch (_) { out.push(line); continue; }
    if (!isObject(item) || String(item.section || "") !== section || !Array.isArray(item.keywords)) {
      out.push(line);
      continue;
    }
    const combined = mergedKeywords(item.keywords, keywords);
    const existing = asKeywords(item.keywords);
    if (combined.length !== existing.length || combined.some((word, i) => word !== existing[i])) {
      item.keywords = combined;
      changed = true;
    }
    out.push(JSON.stringify(item));
    merged = true;
  }
  if (!merged) {
    out.push(JSON.stringify({ keywords, section }));
    changed = true;
  }
  if (changed) await fs.writeFile(absPath, out.join("\n") + "\n", "utf8");
  return changed;
}

function csvCell(value) {
  const text = String(value == null ? "" : value);
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

async function appendReferences(absPath, sources) {
  const rows = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!isObject(source)) continue;
    const name = String(source.name || "").trim();
    const url = String(source.url || "").trim();
    if (!name && !url) continue;
    if (url && !/^https?:\/\//i.test(url)) throw new Error(`kb-writeback node: invalid source url "${url}"`);
    rows.push([name, url, String(source.note || "").trim()]);
  }
  if (rows.length === 0) return false;
  const header = "name,url,note";
  const body = rows.map((row) => row.map(csvCell).join(","));
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  let existing = "";
  try {
    existing = await fs.readFile(absPath, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const lines = existing.split("\n").filter((line) => line.trim());
  if (lines.length === 0) lines.push(header);
  const seen = new Set(lines.slice(1));
  let added = false;
  for (const line of body) {
    if (!seen.has(line)) {
      lines.push(line);
      seen.add(line);
      added = true;
    }
  }
  if (added) await fs.writeFile(absPath, lines.join("\n") + "\n", "utf8");
  return added;
}

function frontMatter(node, fallbackName) {
  const name = String(node.name || fallbackName);
  const nameEn = String(node.nameEn || node.name_en || fallbackName);
  const description = String(node.description || "");
  const descriptionZh = String(node.description_zh || node.descriptionZh || description);
  return [
    "---",
    `description: ${description}`,
    `描述: ${descriptionZh}`,
    `name: ${nameEn}`,
    `名称: ${name}`,
    "---",
    "",
  ].join("\n");
}

async function runKbWriteback(input, data, ctx) {
  const cwd = requireCwd(ctx);
  const base = isObject(input) ? input : {};
  const modeField = String(data.mode || "auto");
  const verdict = String(base.verdict || "");
  const mode = modeField === "auto" ? (AUTO_MODES[verdict] || "") : modeField;
  if (base.isMeta === true || !mode) {
    return {
      port: "out",
      output: { ...base, wrote: [], indexed: false, skipped: base.isMeta === true ? "meta" : "no-mode" },
    };
  }
  if (!["questions", "knowledge", "mysteries"].includes(mode)) {
    throw new Error(`kb-writeback node: unknown mode "${mode}"`);
  }

  const wrote = [];
  const q = String(base.q || "").trim();
  const section = String(base.section || "").trim();
  const targetRel = data.path ? render(String(data.path), input) : (base.path || base.topPath || "");
  const keywords = mergedKeywords(base.keywords, base.writeKeywords);
  let indexed = false;

  if (mode === "questions") {
    if (!q || !section || !targetRel) {
      throw new Error("kb-writeback node: questions mode requires q, section and path");
    }
    const dir = resolveUnder(cwd, String(targetRel));
    const relPrefix = String(targetRel).replace(/\/+$/, "");
    const qPath = path.join(dir, "questions.jsonl");
    if (await appendJsonl(qPath, { q, section }, (x) => `${String(x.q || "")}|${String(x.section || "")}`)) {
      wrote.push(`${relPrefix}/questions.jsonl`);
    }
    if (!hitFromKeywordFile(base.results, relPrefix) && keywords.length) {
      const kPath = path.join(dir, "keywords.jsonl");
      if (await mergeKeywordsJsonl(kPath, keywords, section)) {
        wrote.push(`${relPrefix}/keywords.jsonl`);
      }
    }
    indexed = wrote.length > 0;
  } else if (mode === "mysteries") {
    if (!q) throw new Error("kb-writeback node: mysteries mode requires q");
    const relTarget = targetRel ? String(targetRel) : "gtrees";
    const dir = resolveUnder(cwd, relTarget);
    const mPath = path.join(dir, "mysteries.jsonl");
    if (await appendJsonl(mPath, { q, context: String(base.context || "").trim() }, (x) => String(x.q || ""))) {
      wrote.push(`${relTarget.replace(/\/+$/, "")}/mysteries.jsonl`);
    }
  } else if (mode === "knowledge") {
    if (!q || !section || !targetRel) {
      throw new Error("kb-writeback node: knowledge mode requires q, section and path");
    }
    const dir = resolveUnder(cwd, String(targetRel));
    const relPrefix = String(targetRel).replace(/\/+$/, "");
    let md = await nodeMdPath(dir);
    const node = isObject(base.node) ? base.node : null;
    if (node && node.dir) {
      const newDir = resolveUnder(cwd, String(node.dir));
      await fs.mkdir(newDir, { recursive: true });
      md = path.join(newDir, path.basename(newDir) + ".md");
      const body = String(node.body || "").trim();
      if (!body) throw new Error("kb-writeback node: new node requires body");
      await fs.writeFile(md, frontMatter(node, path.basename(newDir)) + body + "\n", "utf8");
      wrote.push(`${String(node.dir).replace(/\/+$/, "")}/${path.basename(md)}`);
    } else if (isObject(base.appendSection)) {
      const heading = String(base.appendSection.heading || section).trim();
      const body = String(base.appendSection.body || "").trim();
      if (!md || !body) throw new Error("kb-writeback node: appendSection requires an existing node and body");
      const current = await fs.readFile(md, "utf8");
      await fs.writeFile(md, current.replace(/\s*$/, "") + `\n\n## ${heading}\n\n${body}\n`, "utf8");
      wrote.push(`${relPrefix}/${path.basename(md)}`);
    } else {
      throw new Error("kb-writeback node: knowledge mode requires node or appendSection");
    }

    const refDir = node && node.dir ? resolveUnder(cwd, String(node.dir)) : dir;
    const refRel = node && node.dir ? String(node.dir).replace(/\/+$/, "") : relPrefix;
    if (await appendReferences(path.join(refDir, "references.csv"), base.sources)) {
      wrote.push(`${refRel}/references.csv`);
    }
    const qDir = node && node.dir ? refDir : dir;
    const qRel = node && node.dir ? refRel : relPrefix;
    if (await appendJsonl(path.join(qDir, "questions.jsonl"), { q, section }, (x) => `${String(x.q || "")}|${String(x.section || "")}`)) {
      wrote.push(`${qRel}/questions.jsonl`);
    }
    if (!hitFromKeywordFile(base.results, qRel) && keywords.length) {
      if (await mergeKeywordsJsonl(path.join(qDir, "keywords.jsonl"), keywords, section)) {
        wrote.push(`${qRel}/keywords.jsonl`);
      }
    }
    indexed = wrote.length > 0;
  }

  const shouldBuild = data.buildIndex === "yes" || (data.buildIndex !== "no" && indexed);
  if (shouldBuild) {
    try {
      await execFileAsync("python3", ["tools/kb-index/build_index.py"], { cwd, maxBuffer: 4 * 1024 * 1024 });
    } catch (error) {
      throw new Error(`kb-writeback node: build_index.py failed — ${(error.stderr || error.message || "").trim()}`);
    }
  }
  return { port: "out", output: { ...base, wrote, indexed: shouldBuild, skipped: null } };
}

export { runKbQuery, runKbRetrieve, runKbWriteback, asKeywords, resolveUnder, KB_TOOL_DEFS };
export default { runKbQuery, runKbRetrieve, runKbWriteback, asKeywords, resolveUnder, KB_TOOL_DEFS };
