"use strict";

// Drive: browse, search, read slices, upload, export and delete.

import path from "path";
import { PROJECT_ROOT } from "../../../lib/paths/index.js";
import { required, docToken, clampPageSize, listOf, plainText, resolveLocalPath, resolveLocalDir } from "./shared.js";
import { ChannelError, ERROR_KINDS } from "../../../accounts/errors.js";

export function driveListParams(params = {}) {
  const query = { page_size: clampPageSize(params.limit) };
  const folder = folderToken(params.folder);
  if (folder) query.folder_token = folder;
  if (params.pageToken) query.page_token = String(params.pageToken);
  return query;
}

const SEARCH_DOC_TYPES = Object.freeze([
  "doc", "sheet", "bitable", "mindnote", "file", "wiki", "docx", "folder", "catalog", "slides", "shortcut",
]);
const SEARCH_SORTS = Object.freeze({
  default: "",
  edit_time: "EDIT_TIME",
  edit_time_asc: "EDIT_TIME_ASC",
  open_time: "OPEN_TIME",
  create_time: "CREATE_TIME",
});
const SEARCH_QUERY_CHARS = 30;


function searchTime(value, name, nowMs = Date.now()) {
  const raw = String(value).trim();
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    // A small integer is not a timestamp -- the platform reads "31536000" as an
    // unix second of 1971 and then rejects it, so refuse with a reason instead.
    if (n < 1000000000) {
      throw new TypeError(`drive.search: ${name} got ${n}, which is not a unix timestamp (epoch seconds are 10 digits); use 7d/1m/1y or YYYY-MM-DD instead`);
    }
    return n;
  }
  const relative = raw.match(/^(\d+)([dmy])$/);
  if (relative) {
    const n = Number(relative[1]);
    const date = new Date(nowMs);
    if (relative[2] === "d") date.setDate(date.getDate() - n);
    if (relative[2] === "m") date.setMonth(date.getMonth() - n);
    if (relative[2] === "y") date.setFullYear(date.getFullYear() - n);
    return Math.floor(date.getTime() / 1000);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const iso = new Date(`${raw}T00:00:00+08:00`);
    if (!Number.isNaN(iso.getTime())) return Math.floor(iso.getTime() / 1000);
  }
  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) return Math.floor(parsed.getTime() / 1000);
  throw new TypeError(`drive.search: ${name} must be unix seconds, 7d/1m/1y, an ISO timestamp or YYYY-MM-DD, got "${raw}"`);
}

// my_edit_time / my_comment_time are hour-bucketed server-side; asking for 11:37
// and getting 11:00 back is the platform's normal answer, so floor both bounds
// and say so instead of pretending the window is exact.
function hourWindow(since, until, name) {
  if (since === undefined && until === undefined) return null;
  const start = since === undefined ? undefined : Math.floor(searchTime(since, `${name}Since`) / 3600) * 3600;
  const end = until === undefined ? undefined : Math.floor(searchTime(until, `${name}Until`) / 3600) * 3600;
  return { ...(start === undefined ? {} : { start }), ...(end === undefined ? {} : { end }) };
}

function dayWindow(since, until) {
  if (since === undefined && until === undefined) return null;
  const start = since === undefined ? undefined : searchTime(since, "since");
  const end = until === undefined ? undefined : searchTime(until, "until");
  return { ...(start === undefined ? {} : { start }), ...(end === undefined ? {} : { end }) };
}

// One plan, two transports: argv and body are translations of the same decision,
// so a filter exists in both routes or in neither.
function searchPlan(params = {}) {
  const query = params.query === undefined || params.query === null ? "" : String(params.query);
  const points = Array.from(query);
  const truncated = points.length > SEARCH_QUERY_CHARS ? points.slice(0, SEARCH_QUERY_CHARS).join("") : query;

  const docTypes = listOf(params.docTypes || params.doc_types || params.type).map((t) => t.toLowerCase());
  const unknown = docTypes.find((t) => !SEARCH_DOC_TYPES.includes(t));
  if (unknown) throw new TypeError(`drive.search: unknown doc type "${unknown}" (known: ${SEARCH_DOC_TYPES.join(", ")})`);

  const folderTokens = listOf(params.folderTokens || params.folderToken || params.folder);
  const spaceIds = listOf(params.spaceIds || params.space_ids || params.space);
  // Documents live in folders, wiki lives in spaces: the platform forbids asking
  // for both, and a request that asks for both would search neither.
  if (folderTokens.length && spaceIds.length) {
    throw new TypeError("drive.search: folderTokens and spaceIds are exclusive (folders are doc-only, space ids are wiki-only)");
  }

  const creatorIds = listOf(params.creatorIds || params.creator_ids);
  const originalCreatorIds = listOf(params.originalCreatorIds || params.original_creator_ids);
  const chatIds = listOf(params.chatIds || params.chat_ids);
  const sharerIds = listOf(params.sharerIds || params.sharer_ids);
  const secureLabelIds = listOf(params.secureLabelIds || params.secure_label_ids);
  const sortKey = String(params.sort || "default").toLowerCase();
  if (!(sortKey in SEARCH_SORTS)) {
    throw new TypeError(`drive.search: unknown sort "${sortKey}" (known: ${Object.keys(SEARCH_SORTS).join(", ")})`);
  }
  const mine = params.mine === true;
  const createdByMe = params.createdByMe === true || params.created_by_me === true;
  if (createdByMe && originalCreatorIds.length) {
    throw new TypeError("drive.search: createdByMe and originalCreatorIds ask the same question; use one");
  }
  const onlyTitle = params.onlyTitle === true || params.only_title === true;
  const onlyComment = params.onlyComment === true || params.only_comment === true;

  const created = dayWindow(params.createdSince ?? params.created_since, params.createdUntil ?? params.created_until);
  const opened = dayWindow(params.openedSince ?? params.opened_since, params.openedUntil ?? params.opened_until);
  const edited = hourWindow(params.editedSince ?? params.edited_since, params.editedUntil ?? params.edited_until, "edited");
  const commented = hourWindow(params.commentedSince ?? params.commented_since, params.commentedUntil ?? params.commented_until, "commented");

  // An unscoped browse is not "everything": the server answers total:0 because
  // it has no idea where to look. Refuse rather than report a false empty result.
  const scoped = truncated || mine || createdByMe || creatorIds.length || originalCreatorIds.length ||
    folderTokens.length || spaceIds.length || chatIds.length || created || opened || edited || commented;
  if (!scoped) {
    throw new TypeError("drive.search needs a query or a scope filter (mine, createdByMe, creatorIds, folderTokens, spaceIds, chatIds or a time window): an unscoped browse answers 0");
  }

  return {
    query: truncated,
    notice: truncated === query ? "" : `the query was truncated to ${SEARCH_QUERY_CHARS} characters (the platform limit)`,
    docTypes,
    folderTokens,
    spaceIds,
    creatorIds,
    originalCreatorIds,
    chatIds,
    sharerIds,
    secureLabelIds,
    mine,
    createdByMe,
    onlyTitle,
    onlyComment,
    created,
    opened,
    edited,
    commented,
    sort: sortKey === "default" ? "" : sortKey,
    sortType: SEARCH_SORTS[sortKey],
    pageSize: clampPageSize(params.pageSize, 20, 15),
    pageToken: params.pageToken ? String(params.pageToken) : "",
  };
}

function windowArgs(name, window) {
  if (!window) return [];
  return [
    ...(window.start === undefined ? [] : [`--${name}-since`, String(window.start)]),
    ...(window.end === undefined ? [] : [`--${name}-until`, String(window.end)]),
  ];
}

function searchArgs(params) {
  const plan = searchPlan(params);
  return [
    "drive",
    "+search",
    "--page-size",
    String(plan.pageSize),
    ...(plan.query ? ["--query", plan.query] : []),
    ...(plan.docTypes.length ? ["--doc-types", plan.docTypes.join(",")] : []),
    ...(plan.folderTokens.length ? ["--folder-tokens", plan.folderTokens.join(",")] : []),
    ...(plan.spaceIds.length ? ["--space-ids", plan.spaceIds.join(",")] : []),
    ...(plan.mine ? ["--mine"] : []),
    ...(plan.createdByMe ? ["--created-by-me"] : []),
    ...(plan.creatorIds.length ? ["--creator-ids", plan.creatorIds.join(",")] : []),
    ...(plan.originalCreatorIds.length ? ["--original-creator-ids", plan.originalCreatorIds.join(",")] : []),
    ...(plan.chatIds.length ? ["--chat-ids", plan.chatIds.join(",")] : []),
    ...(plan.sharerIds.length ? ["--sharer-ids", plan.sharerIds.join(",")] : []),
    ...(plan.secureLabelIds.length ? ["--secure-label-ids", plan.secureLabelIds.join(",")] : []),
    ...(plan.onlyTitle ? ["--only-title"] : []),
    ...(plan.onlyComment ? ["--only-comment"] : []),
    // The window is already seconds: both routes get the same number, so the CLI
    // never re-parses "7d" its own way and the two routes cannot drift.
    ...windowArgs("created", plan.created),
    ...windowArgs("opened", plan.opened),
    ...windowArgs("edited", plan.edited),
    ...windowArgs("commented", plan.commented),
    ...(plan.sort ? ["--sort", plan.sort] : []),
    ...(plan.pageToken ? ["--page-token", plan.pageToken] : []),
  ];
}

function searchTarget(params, creators = []) {
  const plan = searchPlan(params);
  const shared = {};
  if (plan.onlyTitle) shared.only_title = true;
  if (plan.onlyComment) shared.only_comment = true;
  const ids = plan.mine ? creators : plan.creatorIds;
  if (plan.mine && !ids.length) {
    throw new ChannelError(ERROR_KINDS.PLATFORM, "lark: drive.search could not resolve your open_id for the mine filter");
  }
  if (ids.length) shared.creator_ids = ids;
  if (plan.originalCreatorIds.length) shared.original_creator_ids = plan.originalCreatorIds;
  if (plan.createdByMe) {
    if (!creators.length) {
      throw new ChannelError(ERROR_KINDS.PLATFORM, "lark: drive.search could not resolve your open_id for the createdByMe filter");
    }
    shared.original_creator_ids = creators;
  }
  if (plan.chatIds.length) shared.chat_ids = plan.chatIds;
  if (plan.sharerIds.length) shared.sharer_ids = plan.sharerIds;
  if (plan.secureLabelIds.length) shared.secure_label_ids = plan.secureLabelIds;
  if (plan.created) shared.create_time = plan.created;
  if (plan.opened) shared.open_time = plan.opened;
  if (plan.edited) shared.my_edit_time = plan.edited;
  if (plan.commented) shared.my_comment_time = plan.commented;
  const byType = plan.docTypes.length ? { doc_types: plan.docTypes.map((t) => t.toUpperCase()) } : {};

  // A space id means "wiki only". Sending an empty doc_filter alongside it makes
  // the platform answer 0 (verified), so the doc half is omitted entirely -- and
  // that also stops a space search from quietly returning files outside the space.
  if (plan.spaceIds.length) {
    return {
      method: "POST",
      path: "/open-apis/search/v2/doc_wiki/search",
      data: {
        query: plan.query,
        page_size: plan.pageSize,
        wiki_filter: { ...shared, ...byType, space_ids: plan.spaceIds, ...(plan.sortType ? { sort_type: plan.sortType } : {}) },
        ...(plan.pageToken ? { page_token: plan.pageToken } : {}),
      },
    };
  }

  const data = {
    query: plan.query,
    page_size: plan.pageSize,
    // Always present, even empty: a body with no filter at all answers total:0.
    doc_filter: { ...shared, ...byType, ...(plan.folderTokens.length ? { folder_tokens: plan.folderTokens } : {}), ...(plan.sortType ? { sort_type: plan.sortType } : {}) },
    ...(plan.pageToken ? { page_token: plan.pageToken } : {}),
  };
  // Folder tokens scope documents only, so a folder search must not pretend to
  // cover wiki too -- the CLI omits wiki_filter in exactly this case.
  if (!plan.folderTokens.length) data.wiki_filter = { ...shared, ...byType };
  return { method: "POST", path: "/open-apis/search/v2/doc_wiki/search", data };
}


function isoFrom(seconds, iso) {
  if (iso) return String(iso);
  const n = Number(seconds);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : "";
}

// The search answer carries a lot of metadata (icon_info JSON, version numbers,
// cross-tenant flags) that no caller decides on. Keep the fields that answer
// "which file is this and how do I get it".
function normalizeHit(unit) {
  const meta = (unit && unit.result_meta) || {};
  return {
    token: meta.token || "",
    title: plainText(unit && unit.title_highlighted),
    type: String(meta.doc_types || "").toLowerCase(),
    file_type: meta.file_type || "",
    entity: String((unit && unit.entity_type) || "").toLowerCase(),
    url: meta.url || "",
    owner_id: meta.owner_id || "",
    owner_name: meta.owner_name || "",
    created_at: isoFrom(meta.create_time, meta.create_time_iso),
    updated_at: isoFrom(meta.update_time, meta.update_time_iso),
    cross_tenant: meta.is_cross_tenant === true,
    snippet: plainText(unit && unit.summary_highlighted),
  };
}

function searchShape(data, params = {}) {
  const plan = searchPlan(params);
  const units = (data && (data.res_units || data.results)) || [];
  const total = data && data.total !== undefined ? data.total : null;
  // Measured, not assumed: a 7-day my_edit_time window answered 0 while five
  // documents were created in the same seven days. An edit window that finds
  // nothing is the most likely misread of an empty result, so say it out loud.
  const editWindow = plan.edited || plan.commented;
  const editNotice = total === 0 && editWindow
    ? "no match with the edit/comment window: my_edit_time and my_comment_time appear not to be populated for this account (a 7-day window answered 0 while 5 documents were created in it), so retry without editedSince/commentedSince and filter on createdSince instead"
    : "";
  const notice = [data && data.notice, plan.notice, editNotice].filter(Boolean).join("; ");
  return {
    results: units.map(normalizeHit),
    has_more: Boolean(data && data.has_more === true),
    page_token: (data && data.page_token) || "",
    total,
    ...(notice ? { notice } : {}),
  };
}

async function resolveOpenId(http) {
  const data = await http({ method: "GET", path: "/open-apis/authen/v1/user_info" });
  const openId = (data && (data.open_id || (data.data && data.data.open_id))) || "";
  if (!openId) {
    throw new ChannelError(ERROR_KINDS.PLATFORM, "lark: /authen/v1/user_info returned no open_id, so the mine filter cannot be built");
  }
  return String(openId);
}


function folderToken(value) {
  if (value === undefined || value === null || value === "") return "";
  return docToken(String(value));
}

/** A simple matrix of values becomes the CLI's per-cell objects. */

const DEFAULT_CHUNK = 64 * 1024;
const MAX_CHUNK = 4 * 1024 * 1024;

function clampChunk(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_CHUNK;
  return Math.min(MAX_CHUNK, Math.floor(n));
}

function chunkPlan(params) {
  const offset = Math.max(0, Math.floor(Number(params.offset || 0)) || 0);
  return { offset, limit: clampChunk(params.limit) };
}

/** Cache location for downloaded Drive files; inside the writable user dir. */
function cachePath(token) {
  const safe = String(token).replace(/[^A-Za-z0-9._-]/g, "_");
  return path.join(PROJECT_ROOT, "user", ".cache", "drive", `${safe}.bin`);
}

/**
 * Turn a byte slice into something a model can consume.
 *
 * `auto` means: valid UTF-8 without NUL bytes → text; anything else → base64.
 * A text slice that ends mid-character is trimmed back to the last complete
 * character, and `next_offset` follows the trimmed length, so the next call
 * starts exactly where this one stopped.
 */
function sliceResult(buffer, total, params, baseOffset) {
  const requested = String(params.encoding || "auto");
  if (!["auto", "text", "base64"].includes(requested)) throw new TypeError('drive.read: encoding must be "auto", "text" or "base64"');
  const offset = baseOffset;
  const end = Math.min(total, offset + buffer.length);
  let encoding = requested === "auto" ? sniffEncoding(buffer) : requested;
  let content = "";
  let consumed = buffer.length;

  if (encoding === "text") {
    let cut = buffer.length;
    while (cut > 0) {
      try {
        content = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, cut));
        break;
      } catch {
        cut--;
      }
    }
    if (cut === 0 && buffer.length > 0) {
      // Not text after all: fall back instead of returning mojibake.
      encoding = "base64";
      content = buffer.toString("base64");
      consumed = buffer.length;
    } else {
      consumed = cut;
    }
  }
  if (encoding === "base64") content = buffer.toString("base64");

  const nextOffset = offset + consumed;
  return {
    content,
    encoding,
    offset,
    bytes_read: consumed,
    next_offset: nextOffset,
    eof: nextOffset >= total,
    total_bytes: total,
    truncated: !!(params.limit && requested !== "text" && nextOffset < total),
  };
}

/** NUL bytes or invalid UTF-8 mean "not text"; both are cheap to check. */
function sniffEncoding(buffer) {
  if (buffer.includes(0)) return "base64";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return "text";
  } catch {
    return "base64";
  }
}

const EXPORT_FORMATS = Object.freeze(["docx", "pdf", "xlsx", "csv", "markdown", "base", "pptx"]);

function normalizeDeletes(params) {
  const raw = params.files || (params.tokens ? params.tokens.map((token) => ({ token })) : params.token ? [params] : []);
  if (!Array.isArray(raw) || raw.length === 0) throw new TypeError('drive.delete needs "files" or "token"');
  if (raw.length > 20) throw new TypeError("drive.delete accepts at most 20 files per call");
  return raw.map((entry, i) => {
    const item = entry || {};
    const token = required(item.token || item.file_token || item.fileToken, `files[${i}].token`);
    const type = String(item.type || params.type || "file");
    if (!/^(file|docx|doc|sheet|bitable|mindnote|folder|shortcut|slides)$/.test(type)) {
      throw new TypeError(`drive.delete: unknown type "${type}"`);
    }
    return { token: docToken(token), type };
  });
}


export const DRIVE_ACTIONS = {
  "drive.list": {
    scope: "drive:drive:readonly",
    risk: "read",
    // A folder token is what turns this from "my root" into "browse": the drive
    // root only ever lists top-level folders, so without it a proxy can see a
    // folder exists but never what is inside it.
    args: (params) => [
      "api",
      "GET",
      "/open-apis/drive/v1/files",
      "--params",
      JSON.stringify(driveListParams(params)),
    ],
    http: (params) => ({ method: "GET", path: "/open-apis/drive/v1/files", params: driveListParams(params) }),
  },

  "drive.search": {
    scope: "search:docs:read",
    risk: "read",
    args: (params) => searchArgs(params),
    shape: (data, params) => searchShape(data, params),
    // "mine" is server-side owner filtering keyed on the caller's open_id: the
    // CLI knows who it is, the HTTP route has to ask /authen/v1/user_info first.
    run: async (ctx) => {
      const params = ctx.params;
      if (ctx.cli) return searchShape(await ctx.cli(searchArgs(params)), params);
      const plan = searchPlan(params);
      // Two filters are phrased from the caller's own identity: "mine" (owner)
      // and "createdByMe" (original creator). The CLI knows who it is; over HTTP
      // we ask /authen/v1/user_info once, and only when one of them is used.
      const actor = plan.mine || plan.createdByMe ? [await resolveOpenId(ctx.http)] : [];
      return searchShape(await ctx.http(searchTarget(params, actor)), params);
    },
  },

  "drive.read": {
    scope: "docx:document:readonly",
    risk: "read",
    args: (params) => [
      "drive",
      "+download",
      "--file-token",
      docToken(required(params.token || params.file, "token")),
      "--output",
      cachePath(docToken(required(params.token || params.file, "token"))),
      "--overwrite",
    ],
    http: (params) => ({
      method: "GET",
      path: `/open-apis/drive/v1/files/${encodeURIComponent(docToken(required(params.token || params.file, "token")))}/download`,
      binaryRaw: true,
    }),
    run: async (ctx) => {
      const token = docToken(required(ctx.params.token || ctx.params.file, "token"));
      const params = ctx.params;
      if (ctx.cli) {
        // The CLI only downloads whole files, so the cache is what makes chunked
        // reads cheap: the first call pays the download, every later offset is a
        // local seek.
        const file = cachePath(token);
        ctx.fs.mkdirSync(path.dirname(file), { recursive: true });
        if (params.refresh || !ctx.fs.existsSync(file)) {
          await ctx.cli(["drive", "+download", "--file-token", token, "--output", file, "--overwrite"]);
        }
        const size = ctx.fs.statSync(file).size;
        const { offset, limit } = chunkPlan(params);
        const length = Math.min(limit, Math.max(0, size - offset));
        const fd = ctx.fs.openSync(file, "r");
        try {
          const buffer = Buffer.alloc(length);
          if (length) ctx.fs.readSync(fd, buffer, 0, length, offset);
          return sliceResult(buffer, size, params, offset);
        } finally {
          ctx.fs.closeSync(fd);
        }
      }
      // oauth: no ranged GET on this route, so a whole download is sliced in
      // memory; refusing a huge file is better than buffering it twice.
      const buffer = await ctx.bytes({
        path: `/open-apis/drive/v1/files/${encodeURIComponent(token)}/download`,
      });
      const { offset, limit } = chunkPlan(params);
      const slice = buffer.subarray(offset, Math.min(buffer.length, offset + limit));
      return sliceResult(slice, buffer.length, params, offset);
    },
  },

  "drive.upload": {
    scope: "drive:drive",
    risk: "write",
    args: (params) => {
      const local = resolveLocalPath(params.path || params.file, "path", params);
      return [
        "drive",
        "+upload",
        "--file",
        local,
        ...(params.folder ? ["--folder-token", String(params.folder)] : []),
        ...(params.name ? ["--name", String(params.name)] : []),
      ];
    },
    http: () => {
      throw new ChannelError(ERROR_KINDS.PLATFORM, "lark: drive.upload is only implemented on the cli route (multipart)");
    },
    shape: (data, params) => ({
      file_token: data?.file_token || data?.token || "",
      name: data?.name || String(params.name || path.basename(String(params.path || params.file || ""))),
      parent: data?.parent_token || String(params.folder || ""),
    }),
  },

  "drive.export": {
    scope: "drive:drive",
    risk: "read",
    args: (params) => {
      const extension = required(params.extension || params.ext, "extension");
      if (!EXPORT_FORMATS.includes(extension)) throw new TypeError(`drive.export: unknown extension "${extension}"`);
      // A URL carries its own type; a bare token does not, and Feishu token
      // strings are random ids (no type prefix), so guessing is not an option.
      const target = String(params.token || params.doc || "");
      if (!target) throw new TypeError('drive.export needs "token" or a document URL');
      return [
        "drive",
        "+export",
        ...(/^https?:/.test(target)
          ? ["--url", target]
          : ["--token", docToken(target), "--doc-type", required(params.docType || params.documentType, "docType")]),
        "--file-extension",
        extension,
        "--output-dir",
        resolveLocalDir(params.outputDir, params),
        ...(params.overwrite ? ["--overwrite"] : []),
        ...(params.fileName ? ["--file-name", String(params.fileName)] : []),
      ];
    },
    http: () => {
      throw new ChannelError(ERROR_KINDS.PLATFORM, "lark: drive.export is only implemented on the cli route");
    },
    shape: (data, params) => ({
      // The CLI names the landed file `saved_path` and its size `size_bytes`;
      // `path`/`bytes` never exist. Keep the friendly keys, fill them truthfully.
      path: data?.saved_path || data?.path || data?.file_path || "",
      bytes: data?.size_bytes ?? data?.bytes ?? data?.size ?? 0,
      name: data?.file_name || "",
      file_token: data?.file_token || "",
      ticket: data?.ticket || "",
      extension: String(params.extension || params.ext || ""),
    }),
  },

  "drive.delete": {
    scope: "drive:drive",
    risk: "high",
    args: (params) => {
      const files = normalizeDeletes(params);
      const first = files[0];
      return ["drive", "+delete", "--file-token", first.token, "--type", first.type, "--yes"];
    },
    http: (params) => {
      const files = normalizeDeletes(params);
      const first = files[0];
      return {
        method: "DELETE",
        path: "/open-apis/drive/v1/files/" + encodeURIComponent(first.token),
        params: { type: first.type },
      };
    },
    // The driver sees one request per call, so the multi-file loop lives in the
    // proxy wrapper: this spec keeps the single-file meaning, `expand()` tells
    // the driver how many times to run it.
    expand: (params) => normalizeDeletes(params),
    shape: (data, params) => {
      const files = normalizeDeletes(params);
      const deleted = {
        file_token: data?.file_token || files[0].token,
        type: data?.type || files[0].type,
        deleted: data?.deleted !== false,
        task_id: data?.task_id || "",
        ready: data?.ready === true,
        status: data?.status || "",
      };
      return files.length === 1 ? deleted : { deleted: [deleted] };
    },
  },
};
