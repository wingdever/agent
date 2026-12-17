"use strict";

// device.fs.* handlers for the agent side. Paths are relative to an injected
// root (the agent project root), with traversal and outside-root resolution
// rejected. Binary files use base64 chunk commands; see docs/v2/device-link/files.md.

import fs from "fs";
import path from "path";

const MAX_READ = 200000;

function createFsHandlers({ root }) {
  if (!root || typeof root !== "string") throw new TypeError("fs handlers need a root directory");
  const base = path.resolve(root);

  function resolve(relative) {
    const clean = String(relative == null ? "" : relative).trim().replace(/\\/g, "/");
    if (!clean) return base;
    if (clean.split("/").some((seg) => seg === "..")) throw new Error("path traversal rejected");
    const target = path.resolve(base, clean);
    if (target !== base && !target.startsWith(base + path.sep)) throw new Error("path outside workspace rejected");
    return target;
  }

  function mimeOf(name) {
    const ext = String(name).split(".").pop().toLowerCase();
    if (["txt", "md", "json", "log", "xml", "csv"].includes(ext)) return "text";
    if (["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext)) return "image";
    if (["mp3", "wav", "ogg", "m4a", "aac", "flac"].includes(ext)) return "audio";
    if (["mp4", "mkv", "avi", "mov", "webm"].includes(ext)) return "video";
    if (ext === "pdf") return "pdf";
    return "binary";
  }

  function list(params = {}) {
    const dir = resolve(params.path);
    let stat;
    try { stat = fs.statSync(dir); } catch (_) { throw new Error("path not found: " + (params.path || "")); }
    if (!stat.isDirectory()) throw new Error("not a directory: " + (params.path || ""));
    const entries = fs.readdirSync(dir).map((name) => {
      const full = path.join(dir, name);
      let isDirectory = false, size = 0;
      try {
        const s = fs.statSync(full);
        isDirectory = s.isDirectory();
        size = s.isFile() ? s.size : 0;
      } catch (_) { /* keep defaults */ }
      return { name, isDirectory, size, mime: isDirectory ? "dir" : mimeOf(name) };
    });
    return { entries };
  }

  function read(params = {}) {
    const target = resolve(params.path);
    let stat;
    try { stat = fs.statSync(target); } catch (_) { throw new Error("path not found: " + (params.path || "")); }
    if (stat.isDirectory()) return { path: params.path || "", isDirectory: true, content: "", truncated: false };
    const truncated = stat.size > MAX_READ;
    const content = fs.readFileSync(target, "utf8").slice(0, MAX_READ);
    return { path: params.path || "", isDirectory: false, content, truncated };
  }

  function write(params = {}) {
    const target = resolve(params.path);
    if (!params.path) throw new Error("path required");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, String(params.content == null ? "" : params.content), "utf8");
    return { ok: true };
  }

  function remove(params = {}) {
    const target = resolve(params.path);
    if (!params.path) throw new Error("path required");
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      if (fs.readdirSync(target).length) throw new Error("directory not empty");
      fs.rmdirSync(target);
    } else {
      fs.unlinkSync(target);
    }
    return { ok: true };
  }

  function readChunk(params = {}) {
    const target = resolve(params.path);
    let stat;
    try { stat = fs.statSync(target); } catch (_) { throw new Error("path not found: " + (params.path || "")); }
    if (!stat.isFile()) throw new Error("not a file: " + (params.path || ""));
    const offset = Number(params.offset == null ? 0 : params.offset);
    const length = Number(params.length == null ? 32768 : params.length);
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length < 1 || length > 48 * 1024) {
      throw new Error("invalid offset/length");
    }
    const size = stat.size;
    const actual = Math.max(0, Math.min(length, size - offset));
    const buf = Buffer.alloc(actual);
    if (actual > 0) {
      const fd = fs.openSync(target, "r");
      try { fs.readSync(fd, buf, 0, actual, offset); } finally { fs.closeSync(fd); }
    }
    return { chunk: buf.toString("base64"), size: buf.length, eof: offset + buf.length >= size };
  }

  function writeChunk(params = {}) {
    const target = resolve(params.path);
    if (!params.path) throw new Error("path required");
    const offset = Number(params.offset == null ? 0 : params.offset);
    if (!Number.isInteger(offset) || offset < 0) throw new Error("invalid offset");
    if (typeof params.chunk !== "string") throw new Error("chunk required");
    const buf = Buffer.from(params.chunk, "base64");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (!fs.existsSync(target)) fs.writeFileSync(target, Buffer.alloc(0));
    const fd = fs.openSync(target, "r+");
    try { fs.writeSync(fd, buf, 0, buf.length, offset); } finally { fs.closeSync(fd); }
    return { received: buf.length };
  }

  return {
    "device.fs.list": list,
    "device.fs.read": read,
    "device.fs.write": write,
    "device.fs.remove": remove,
    "device.fs.readChunk": readChunk,
    "device.fs.writeChunk": writeChunk,
  };
}

const __exports = { createFsHandlers };
export { createFsHandlers };
export default __exports;
