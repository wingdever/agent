"use strict";

// Documents: read, list blocks, create, append and patch/write.

import { required, docToken, clampPageSize } from "./shared.js";



function blockIdsOf(params = {}) {
  const ids = Array.isArray(params.blockIds)
    ? params.blockIds.map(String)
    : params.blockId || params.block_id
      ? [String(params.blockId || params.block_id)]
      : [];
  return ids;
}

function docWriteArgs(params) {
  const doc = docToken(required(params.doc, "doc"));
  const mode = String(params.mode || "");
  if (mode === "replace") {
    // An empty replacement is legal and means "delete the match", so only
    // the pattern is mandatory here.
    const replacement = params.replacement === undefined ? "" : String(params.replacement);
    return [
      "docs",
      "+update",
      "--doc",
      doc,
      "--command",
      "str_replace",
      "--pattern",
      required(params.pattern, "pattern"),
      "--content",
      replacement,
      "--doc-format",
      "markdown",
    ];
  }
  if (mode === "overwrite") {
    return [
      "docs",
      "+update",
      "--doc",
      doc,
      "--command",
      "overwrite",
      "--content",
      required(params.content, "content"),
      "--doc-format",
      "markdown",
    ];
  }
  // Block-level edits: address one block (or a sibling range) by id. This is
  // how you touch a table, an image, or a paragraph without regex-ing text.
  if (mode === "block.replace" || mode === "block.insert") {
    return [
      "docs",
      "+update",
      "--doc",
      doc,
      "--command",
      mode === "block.replace" ? "block_replace" : "block_insert_after",
      "--block-id",
      required(params.blockId || params.block_id, "blockId"),
      "--content",
      required(params.content, "content"),
      "--doc-format",
      "markdown",
    ];
  }
  if (mode === "block.delete") {
    const ids = blockIdsOf(params);
    if (!ids.length && !(params.startBlockId && params.endBlockId)) {
      throw new TypeError('doc.write block.delete needs "blockId"/"blockIds" or "startBlockId" + "endBlockId"');
    }
    return [
      "docs",
      "+update",
      "--doc",
      doc,
      "--command",
      "block_delete",
      ...(ids.length ? ["--block-id", ids.join(",")] : ["--start-block-id", String(params.startBlockId), "--end-block-id", String(params.endBlockId)]),
    ];
  }
  throw new TypeError('doc.write needs mode "replace", "overwrite", "block.replace", "block.insert" or "block.delete"');
}

// The HTTP route's body for the same intent. `append` is CLI sugar (it turns into
// block_insert_after with the "-1" end sentinel), so it is spelled out here rather
// than assumed; `str_delete` exists server-side but is not exposed by the CLI, and
// an empty str_replace already means delete.
function docWriteBody(params) {
  const mode = String(params.mode || "");
  const base = {
    scene: "DoubaoCLI",
    format: String(params.format || "markdown"),
    revision_id: params.revisionId === undefined ? -1 : Number(params.revisionId),
  };
  if (mode === "replace") {
    return {
      ...base,
      command: "str_replace",
      pattern: required(params.pattern, "pattern"),
      content: params.replacement === undefined ? "" : String(params.replacement),
    };
  }
  if (mode === "overwrite") return { ...base, command: "overwrite", content: required(params.content, "content") };
  if (mode === "block.replace" || mode === "block.insert") {
    return {
      ...base,
      command: mode === "block.replace" ? "block_replace" : "block_insert_after",
      block_id: String(required(params.blockId || params.block_id, "blockId")),
      content: required(params.content, "content"),
    };
  }
  if (mode === "block.delete") {
    const ids = blockIdsOf(params);
    if (!ids.length && !(params.startBlockId && params.endBlockId)) {
      throw new TypeError('doc.write block.delete needs "blockId"/"blockIds" or "startBlockId" + "endBlockId"');
    }
    return ids.length
      ? { ...base, command: "block_delete", block_id: ids.join(",") }
      : { ...base, command: "block_delete", start_block_id: String(params.startBlockId), end_block_id: String(params.endBlockId) };
  }
  throw new TypeError('doc.write needs mode "replace", "overwrite", "block.replace", "block.insert" or "block.delete"');
}

function docWriteShape(data, params) {
  const revision = data?.document?.revision_id ?? data?.revision_id ?? data?.revision ?? 0;
  const mode = String(params.mode || "");
  // Both routes can fail "softly": result:"failed" with warnings worth showing.
  const warnings = Array.isArray(data?.warnings) ? data.warnings : [];
  const result = data?.result || (warnings.length ? "failed" : "success");
  const common = { mode, revision, result, ...(warnings.length ? { warnings } : {}) };
  if (mode === "overwrite") return { ...common, overwritten: true };
  if (mode === "replace") {
    return {
      ...common,
      pattern: String(params.pattern || ""),
      replaced_with: params.replacement === undefined ? "" : String(params.replacement),
    };
  }
  if (mode === "block.delete") {
    const ids = blockIdsOf(params);
    return { ...common, deleted_blocks: ids.length || (params.startBlockId ? 1 : 0) };
  }
  return { ...common, block_id: String(params.blockId || params.block_id || "") };
}


function markdownLines(content) {
  const text = String(content ?? "");
  if (!text) throw new TypeError('action needs "content"');
  return text
    .split("\n")
    .map((line) => ({
      block_type: 2,
      text: { elements: [{ text_run: { content: line } }] },
    }));
}


function flattenBlock(block) {
  const type = block.block_type;
  const payload = block.text || block.heading1 || block.heading2 || block.heading3 || block.bullet || block.ordered || block.code || block.quote || block.todo || null;
  const text = payload && Array.isArray(payload.elements)
    ? payload.elements.map((el) => (el && el.text_run && el.text_run.content) || "").join("")
    : "";
  return {
    block_id: block.block_id || "",
    type: BLOCK_TYPES[type] || `type:${type}`,
    parent_id: block.parent_id || "",
    text,
    children: Array.isArray(block.children) ? block.children : [],
  };
}

// The numeric block_type enum, named. Only the ones a caller can act on.
const BLOCK_TYPES = Object.freeze({
  1: "page",
  2: "text",
  3: "h1",
  4: "h2",
  5: "h3",
  6: "h4",
  7: "h5",
  8: "h6",
  9: "h7",
  10: "bullet",
  11: "ordered",
  12: "code",
  13: "quote",
  19: "callout",
  27: "image",
  31: "table",
  32: "table_cell",
});

/** Accepts {{files:[{{token,type}}], {tokens:[...], type}, or a single {token,type}. */

export const DOC_ACTIONS = {
  "doc.read": {
    scope: "docx:document:readonly",
    risk: "read",
    args: (params) => [
      "docs",
      "+fetch",
      "--doc",
      required(params.doc, "doc"),
      "--doc-format",
      "markdown",
      ...(params.scope ? ["--scope", String(params.scope)] : []),
    ],
    http: (params) => ({
      method: "GET",
      path: `/open-apis/docx/v1/documents/${encodeURIComponent(docToken(params.doc))}/raw_content`,
    }),
    // The CLI nests the answer under `document`, the HTTP route does not. Callers
    // should not have to know which one ran, so both land on the same keys.
    shape: (data) => {
      const doc = data && data.document ? data.document : data || {};
      return {
        content: doc.content ?? doc.raw_content ?? "",
        document_id: doc.document_id || "",
        title: doc.title || "",
        revision: doc.revision_id ?? doc.revision ?? 0,
      };
    },
  },

  "doc.blocks": {
    scope: "docx:document:readonly",
    risk: "read",
    args: (params) => [
      "api",
      "GET",
      `/open-apis/docx/v1/documents/${encodeURIComponent(docToken(required(params.doc, "doc")))}/blocks`,
      "--params",
      JSON.stringify({ page_size: clampPageSize(params.pageSize, 500, 100), ...(params.pageToken ? { page_token: String(params.pageToken) } : {}) }),
    ],
    http: (params) => ({
      method: "GET",
      path: `/open-apis/docx/v1/documents/${encodeURIComponent(docToken(required(params.doc, "doc")))}/blocks`,
      params: { page_size: clampPageSize(params.pageSize, 500, 100), ...(params.pageToken ? { page_token: String(params.pageToken) } : {}) },
    }),
    // A block's payload is a keyed union (`text`, `heading1`, …) whose key is
    // implied by block_type. Flattening it into text + type is what a caller
    // actually decides on, and keeps the raw block out of the model's context.
    shape: (data) => ({
      blocks: (data?.items || []).map(flattenBlock),
      has_more: data?.has_more === true,
      page_token: data?.page_token || "",
    }),
  },

  "doc.create": {
    scope: "docx:document",
    risk: "write",
    args: (params) => [
      "docs",
      "+create",
      "--title",
      required(params.title, "title"),
      "--content",
      required(params.content, "content"),
      "--doc-format",
      "markdown",
      ...(params.folder ? ["--parent-token", String(params.folder)] : []),
    ],
    http: (params) => ({
      method: "POST",
      path: "/open-apis/docx/v1/documents",
      data: { title: String(params.title), ...(params.folder ? { folder_token: String(params.folder) } : {}) },
    }),
    shape: (data, params) => ({
      document_id: data?.document?.document_id || data?.document_id || "",
      // The create call returns an id and a url but not the title it was given.
      title: data?.document?.title || String(params.title || ""),
      url: data?.document?.url || "",
    }),
  },

  "doc.append": {
    scope: "docx:document",
    risk: "write",
    args: (params) => [
      "docs",
      "+update",
      "--doc",
      docToken(required(params.doc, "doc")),
      "--command",
      "append",
      "--content",
      required(params.content, "content"),
      "--doc-format",
      "markdown",
    ],
    http: (params) => ({
      method: "POST",
      path: `/open-apis/docx/v1/documents/${encodeURIComponent(docToken(required(params.doc, "doc")))}/blocks/${encodeURIComponent(
        docToken(required(params.doc, "doc"))
      )}/children`,
      data: { children: markdownLines(params.content), index: 0 },
    }),
    shape: (data, params) => ({ appended_blocks: (data?.children || []).length || markdownLines(params.content).length }),
  },

  "doc.write": {
    scope: "docx:document",
    risk: (params) => {
      const mode = String(params.mode || "");
      // overwrite wipes a document, block.delete removes content: both are
      // "cannot be read back", so both sit above plain writes.
      return mode === "overwrite" || mode === "block.delete" ? "high" : "write";
    },
    args: (params) => docWriteArgs(params),
    shape: (data, params) => docWriteShape(data, params),
    // Both routes can do every mode. They differ only in transport: the CLI
    // speaks the docs_ai command API on our behalf, the oauth route speaks it
    // itself. Same command names, so this is one mapping, not two.
    run: async (ctx) => {
      const params = ctx.params;
      if (ctx.cli) return docWriteShape(await ctx.cli(docWriteArgs(params)), params);
      const token = docToken(required(params.doc, "doc"));
      return docWriteShape(
        await ctx.http({
          method: "PUT",
          path: `/open-apis/docs_ai/v1/documents/${encodeURIComponent(token)}`,
          data: docWriteBody(params),
        }),
        params
      );
    },
  },
};
