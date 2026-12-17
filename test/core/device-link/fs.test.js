"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { createFsHandlers } from "../../../core/device-link/fs.js";

function tmpRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dl-fs-"));
  fs.mkdirSync(path.join(dir, "sub"));
  fs.writeFileSync(path.join(dir, "sub", "a.txt"), "hello");
  return dir;
}

test("fs.list returns entries with name/isDirectory/size/mime", () => {
  const h = createFsHandlers({ root: tmpRoot() });
  const res = h["device.fs.list"]({ path: "" });
  assert.deepEqual(res.entries.find((e) => e.name === "sub"), { name: "sub", isDirectory: true, size: 0, mime: "dir" });
});

test("fs.read reads a file and reports a directory", () => {
  const h = createFsHandlers({ root: tmpRoot() });
  const file = h["device.fs.read"]({ path: "sub/a.txt" });
  assert.equal(file.content, "hello");
  assert.equal(file.isDirectory, false);
  const dir = h["device.fs.read"]({ path: "sub" });
  assert.equal(dir.isDirectory, true);
});

test("fs.write creates nested files and fs.remove deletes them", () => {
  const h = createFsHandlers({ root: tmpRoot() });
  h["device.fs.write"]({ path: "x/y.txt", content: "data" });
  assert.equal(h["device.fs.read"]({ path: "x/y.txt" }).content, "data");
  h["device.fs.remove"]({ path: "x/y.txt" });
  assert.throws(() => h["device.fs.read"]({ path: "x/y.txt" }), /not found/);
});

test("fs rejects path traversal and absolute paths", () => {
  const h = createFsHandlers({ root: tmpRoot() });
  assert.throws(() => h["device.fs.read"]({ path: "../secret" }), /traversal/);
  assert.throws(() => h["device.fs.read"]({ path: "/etc/passwd" }), /outside workspace/);
});

test("fs.remove refuses non-empty directory", () => {
  const h = createFsHandlers({ root: tmpRoot() });
  assert.throws(() => h["device.fs.remove"]({ path: "sub" }), /not empty/);
});

test("readChunk/writeChunk round-trip binary data in pieces", () => {
  const h = createFsHandlers({ root: tmpRoot() });
  const bytes = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x41, 0x42, 0x43]);
  // write in three chunks at increasing offsets
  assert.deepEqual(h["device.fs.writeChunk"]({ path: "bin.dat", offset: 0, chunk: bytes.subarray(0, 2).toString("base64") }), { received: 2 });
  assert.deepEqual(h["device.fs.writeChunk"]({ path: "bin.dat", offset: 2, chunk: bytes.subarray(2, 5).toString("base64") }), { received: 3 });
  assert.deepEqual(h["device.fs.writeChunk"]({ path: "bin.dat", offset: 5, chunk: bytes.subarray(5).toString("base64") }), { received: 2 });
  // read back in two chunks
  const c1 = h["device.fs.readChunk"]({ path: "bin.dat", offset: 0, length: 3 });
  const c2 = h["device.fs.readChunk"]({ path: "bin.dat", offset: 3, length: 3 });
  const c3 = h["device.fs.readChunk"]({ path: "bin.dat", offset: 6, length: 3 });
  assert.equal(c1.size, 3); assert.equal(c1.eof, false);
  assert.equal(c2.size, 3); assert.equal(c2.eof, false);
  assert.equal(c3.size, 1); assert.equal(c3.eof, true);
  const joined = Buffer.concat([Buffer.from(c1.chunk, "base64"), Buffer.from(c2.chunk, "base64"), Buffer.from(c3.chunk, "base64")]);
  assert.deepEqual(joined, bytes);
});

test("readChunk rejects invalid offset/length and non-files", () => {
  const h = createFsHandlers({ root: tmpRoot() });
  assert.throws(() => h["device.fs.readChunk"]({ path: "sub", offset: 0, length: 3 }), /not a file/);
  assert.throws(() => h["device.fs.readChunk"]({ path: "sub/a.txt", offset: -1, length: 3 }), /invalid/);
  assert.throws(() => h["device.fs.readChunk"]({ path: "sub/a.txt", offset: 0, length: 2 * 1024 * 1024 }), /invalid/);
});
