"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connectSqlite } from "../../../core/storage/sqlite-engine.js";

test("sqlite compatibility engine maps placeholders, defaults, now() and bound values", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "sqlite-engine-"));
  const db = await connectSqlite(path.join(dir, "store.db"));
  try {
    db.exec(`
      CREATE TABLE sample (
        id TEXT PRIMARY KEY,
        label TEXT,
        enabled INTEGER,
        created_at TEXT NOT NULL DEFAULT now(),
        touched_at TEXT
      )
    `);
    const at = new Date("2026-01-02T03:04:05.678Z");
    db.prepare(
      "INSERT INTO sample (id, label, enabled, created_at, touched_at) VALUES ($1, $2, $3, $4, now())"
    ).run("a", "hello", true, at);

    const row = db.prepare(
      "SELECT id, label, enabled, created_at, touched_at FROM sample WHERE label = $2 AND id = $1"
    ).get("a", "hello");
    assert.equal(row.label, "hello");
    assert.equal(row.enabled, 1);
    assert.equal(row.created_at, "2026-01-02 03:04:05.678");
    assert.match(row.touched_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/);

    db.prepare(
      "INSERT INTO sample (id, label, enabled, touched_at) VALUES ($1, $2, $3, $4)"
    ).run("b", "defaults", undefined, undefined);
    const defaults = db.prepare("SELECT enabled, touched_at, created_at FROM sample WHERE id = $1").get("b");
    assert.equal(defaults.enabled, null);
    assert.equal(defaults.touched_at, null);
    assert.match(defaults.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/);

    const wide = db.prepare("SELECT $10 AS tenth, $2 AS second").get(1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
    assert.deepEqual(wide, { tenth: 10, second: 2 });

    const updated = db.prepare("UPDATE sample SET touched_at = now() WHERE id = $1").run("a");
    assert.equal(updated.changes, 1);
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM sample WHERE id = $1 OR id = $1").get("a").n,
      1
    );
  } finally {
    db.close();
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});
