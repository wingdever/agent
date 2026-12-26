"use strict";

// SQLite compatibility connection for platforms without a pg-micro binary
// (currently Windows). The repositories use PostgreSQL-style $N placeholders
// and now(); this adapter maps those two constructs onto SQLite so the same
// queries run unchanged.

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const NOW_SQL = "strftime('%Y-%m-%d %H:%M:%f', 'now')";

function translate(sql) {
  const order = [];
  let text = sql.replace(/\$(\d+)/g, (_, index) => {
    order.push(Number(index) - 1);
    return "?";
  });
  // SQLite only accepts constant expressions in DEFAULT clauses; a
  // parenthesized strftime() is evaluated for each inserted row.
  text = text.replace(/\bDEFAULT\s+now\(\)/gi, `DEFAULT (${NOW_SQL})`);
  text = text.replace(/\bnow\(\)/gi, NOW_SQL);
  return { text, order };
}

function normalizeValue(value) {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString().slice(0, 23).replace("T", " ");
  return value;
}

function bindParams(params, order) {
  if (!order.length) return params.map(normalizeValue);
  return order.map((index) => normalizeValue(params[index]));
}

export async function connectSqlite(file) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("synchronous = NORMAL");
  // pg-micro does not enforce foreign keys; keep the same behavior so its
  // repositories remain the single place responsible for cascades.
  db.pragma("foreign_keys = OFF");

  return {
    prepare(sql) {
      const { text, order } = translate(sql);
      const statement = db.prepare(text);
      return {
        get: (...params) => statement.get(...bindParams(params, order)),
        all: (...params) => statement.all(...bindParams(params, order)),
        run: (...params) => statement.run(...bindParams(params, order)),
      };
    },
    exec(sql) {
      return db.exec(translate(sql).text);
    },
    close() {
      return db.close();
    },
  };
}
