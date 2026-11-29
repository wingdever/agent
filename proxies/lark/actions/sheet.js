"use strict";

// Sheets: read CSV, inspect a workbook, write rectangles or batches.

import { required, docToken } from "./shared.js";
import { ChannelError, ERROR_KINDS } from "../../../accounts/errors.js";



function cellsFrom(values) {
  if (!Array.isArray(values) || !values.length) throw new TypeError('action needs "values" (a 2D array)');
  return values.map((row) => (Array.isArray(row) ? row : [row]).map((value) => ({ value })));
}

/** Markdown -> docx text blocks, one block per line, so an append is readable. */

function clampChars(value) {
  const chars = Number(value);
  if (!Number.isFinite(chars) || chars <= 0) return 120000;
  return Math.min(1000000, Math.floor(chars));
}

/** Drop trailing empty rows and columns, keeping the original width semantics. */
function trimSheetPayload(payload, params = {}) {
  if (!payload || typeof payload.csv !== "string") return payload;
  // An explicit range is a promise about which cells come back: trimming it
  // would silently drop the blank rows the caller asked for (and break row
  // alignment). Only whole-sheet reads get trimmed.
  if (params.range) return { ...payload, trimmed: false };
  const rows = parseCsv(payload.csv);
  let lastRow = -1;
  let lastCol = -1;
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      if (rows[r][c] !== "") {
        lastRow = Math.max(lastRow, r);
        lastCol = Math.max(lastCol, c);
      }
    }
  }
  if (lastRow < 0) return { ...payload, csv: "", trimmed: true };
  const kept = rows.slice(0, lastRow + 1).map((row) => row.slice(0, lastCol + 1));
  return { ...payload, csv: toCsv(kept), trimmed: true, rows: kept.length, columns: lastCol + 1 };
}

/** Minimal RFC4180 reader: quotes are the only thing that can contain a comma. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** RFC4180-ish quoting: only quote when the cell contains a comma, quote or newline. */
function toCsv(rows) {
  return rows
    .map((row) =>
      (row || [])
        .map((cell) => {
          const text = cell === null || cell === undefined ? "" : String(cell);
          return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
        })
        .join(",")
    )
    .join("\n");
}

function clampRows(value) {
  const rows = Number(value);
  if (!Number.isFinite(rows) || rows < 0) return 20;
  return Math.min(200, Math.floor(rows));
}


export const SHEET_ACTIONS = {
  "sheet.read": {
    scope: "sheets:spreadsheet:readonly",
    risk: "read",
    args: (params) => [
      "sheets",
      "+csv-get",
      "--spreadsheet-token",
      docToken(required(params.token || params.spreadsheet, "token")),
      ...(params.sheetId ? ["--sheet-id", String(params.sheetId)] : ["--sheet-name", required(params.sheet || params.sheetName, "sheet")]),
      ...(params.range ? ["--range", String(params.range)] : []),
      "--max-chars",
      String(clampChars(params.maxChars)),
    ],
    http: (params) => ({
      method: "GET",
      path: `/open-apis/sheets/v2/spreadsheets/${encodeURIComponent(docToken(required(params.token || params.spreadsheet, "token")))}/values/${encodeURIComponent(
        `${params.sheetId || required(params.sheet || params.sheetName, "sheet")}!${params.range || ""}`
      )}`,
    }),
    shape: (data) => {
      // The CLI already answers in csv; only the HTTP route needs reshaping.
      if (data && typeof data.csv === "string") return data;
      const range = data && data.valueRange;
      return { csv: toCsv((range && range.values) || []), actual_range: (range && range.range) || "" };
    },
    // A whole-sheet read comes back as the full grid (A1:T200 for a 4-row table):
    // 4000 mostly-empty cells for 12 values. Trailing blank rows and columns are
    // noise, so trim them for every consumer, on both routes.
    post: trimSheetPayload,
  },

  "sheet.info": {
    scope: "sheets:spreadsheet:readonly",
    risk: "read",
    args: (params) => [
      "sheets",
      "+workbook-info",
      "--spreadsheet-token",
      docToken(required(params.token || params.spreadsheet, "token")),
    ],
    http: (params) => ({
      method: "GET",
      path: `/open-apis/sheets/v3/spreadsheets/${encodeURIComponent(docToken(required(params.token || params.spreadsheet, "token")))}/sheets/query`,
    }),
    // The real CLI calls the field sheet_name while the fake fixture (written
    // before a real workbook was ever opened) called it title. Normalize, so a
    // caller can pass sheets[0].title straight back into sheet.read.
    shape: (data) => ({
      title: data?.title || "",
      document_id: data?.token || "",
      revision: data?.revision ?? 0,
      sheets: (data?.sheets || []).map((s) => ({
        sheet_id: s.sheet_id || "",
        title: s.title || s.sheet_name || "",
        rows: s.row_count ?? s.rows ?? 0,
        columns: s.column_count ?? s.columns ?? 0,
        hidden: s.is_hidden === true,
      })),
    }),
  },

  "sheet.write": {
    scope: "sheets:spreadsheet",
    risk: "write",
    // Two shapes, one action: a single rectangle, or a batch of rectangles that
    // may even live on different sheets. The platform writes the batch as one
    // request and fails fast, so a half-written sheet is not a possible outcome.
    args: (params) => {
      const token = docToken(required(params.token || params.spreadsheet, "token"));
      const writes = params.writes;
      if (Array.isArray(writes) && writes.length) {
        if (writes.length > 100) throw new TypeError("sheet.write accepts at most 100 writes per call");
        const items = writes.map((item, i) => {
          const range = required(item && item.range, `writes[${i}].range`);
          const selector = item.sheet_id || item.sheetId
            ? { sheet_id: String(item.sheet_id || item.sheetId) }
            : item.sheet_name || item.sheet
              ? { sheet_name: String(item.sheet_name || item.sheet) }
              : {};
          return { ...selector, range, cells: cellsFrom(item.values ?? item.cells) };
        });
        // The CLI wants a default sheet even when every item names its own.
        const fallback = params.sheetId
          ? ["--sheet-id", String(params.sheetId)]
          : ["--sheet-name", required(params.sheet || params.sheetName, "sheet")];
        return ["sheets", "+cells-set", "--spreadsheet-token", token, ...fallback, "--writes", JSON.stringify(items)];
      }
      return [
        "sheets",
        "+cells-set",
        "--spreadsheet-token",
        token,
        ...(params.sheetId ? ["--sheet-id", String(params.sheetId)] : ["--sheet-name", required(params.sheet || params.sheetName, "sheet")]),
        "--range",
        required(params.range, "range"),
        "--cells",
        JSON.stringify(cellsFrom(params.values)),
      ];
    },
    http: (params) => {
      if (Array.isArray(params.writes) && params.writes.length) {
        throw new ChannelError(ERROR_KINDS.PLATFORM, "lark: multi-range sheet.write is only implemented on the cli route");
      }
      return {
        method: "PUT",
        path: `/open-apis/sheets/v2/spreadsheets/${encodeURIComponent(docToken(required(params.token || params.spreadsheet, "token")))}/values`,
        data: {
          valueRange: {
            range: `${params.sheetId || required(params.sheet || params.sheetName, "sheet")}!${required(params.range, "range")}`,
            values: params.values,
          },
        },
      };
    },
    shape: (data, params) => {
      if (Array.isArray(params.writes) && params.writes.length) {
        const cells = params.writes.reduce((n, w) => n + (Array.isArray(w.values || w.cells) ? (w.values || w.cells).reduce((m, r) => m + (r ? r.length : 0), 0) : 0), 0);
        return {
          updated_ranges: params.writes.map((w) => `${w.sheet_name || w.sheet || w.sheet_id || w.sheetId || params.sheet || params.sheetId}!${w.range}`),
          updated_cells: cells,
          revision: data?.revision ?? 0,
        };
      }
      return {
        updated_range: data?.updatedRange || `${params.sheet || params.sheetId}!${params.range}`,
        updated_cells: Array.isArray(params.values) ? params.values.reduce((n, row) => n + (row ? row.length : 0), 0) : 0,
        revision: data?.revision ?? 0,
      };
    },
  },
};
