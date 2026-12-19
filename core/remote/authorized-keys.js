"use strict";

// remote/authorized_keys: one trusted client per line,
//   <base64 SPKI DER> <name> added=<ts> [seen=<ts>] [other=kept]
// "#" lines are comments and kept; unknown key=value fields are kept.
// The name may contain spaces; key=value fields come after it.

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fingerprint } from "./keys.js";

export function timestamp(date = new Date()) {
  return date.toISOString().replace("T", " ").replace("Z", "");
}

function parseLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return { raw: line };
  const words = trimmed.split(/\s+/);
  const key = words.shift();
  const nameWords = [];
  const fields = {};
  for (const word of words) {
    const m = /^([a-z_]+)=(.*)$/.exec(word);
    if (m) fields[m[1]] = m[2];
    else nameWords.push(word);
  }
  let spki;
  try {
    spki = Buffer.from(key, "base64");
    crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
  } catch (_) {
    return { raw: line }; // not a key: keep the line untouched
  }
  // Timestamps hold a space ("YYYY-MM-DD HH:mm:ss.fff"): stored with "T".
  for (const k of ["added", "seen"]) if (fields[k]) fields[k] = fields[k].replace("T", " ");
  return { key, spki, fingerprint: fingerprint(spki), name: nameWords.join(" "), fields };
}

function formatEntry(entry) {
  if (entry.raw !== undefined) return entry.raw;
  const fields = Object.entries(entry.fields).map(([k, v]) => k + "=" + String(v).replace(" ", "T"));
  return [entry.key, entry.name.replace(/\s+/g, " ").trim() || "device", ...fields].join(" ");
}

export class AuthorizedKeys {
  constructor(file) {
    this.file = file;
  }

  entries() {
    let text = "";
    try { text = fs.readFileSync(this.file, "utf8"); } catch (_) { return []; }
    return text.split("\n").filter((line, i, all) => i < all.length - 1 || line !== "").map(parseLine);
  }

  save(entries) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, entries.map(formatEntry).join("\n") + "\n", { mode: 0o600 });
  }

  find(fp) {
    return this.entries().find((e) => e.fingerprint === fp) || null;
  }

  // Adds the key, or renames it when already present.
  add(spki, name) {
    const entries = this.entries();
    const fp = fingerprint(spki);
    const existing = entries.find((e) => e.fingerprint === fp);
    if (existing) existing.name = name || existing.name;
    else entries.push({ key: spki.toString("base64"), spki, fingerprint: fp, name: name || "device", fields: { added: timestamp() } });
    this.save(entries);
    return fp;
  }

  remove(fp) {
    const entries = this.entries();
    const kept = entries.filter((e) => e.fingerprint !== fp);
    if (kept.length === entries.length) return false;
    this.save(kept);
    return true;
  }

  touch(fp, at = new Date()) {
    const entries = this.entries();
    const entry = entries.find((e) => e.fingerprint === fp);
    if (!entry) return;
    entry.fields.seen = timestamp(at);
    this.save(entries);
  }

  list() {
    return this.entries().filter((e) => e.fingerprint).map((e) => ({
      fingerprint: e.fingerprint,
      name: e.name,
      added_at: e.fields.added || null,
      last_seen_at: e.fields.seen || null,
    }));
  }
}

const __exports = { AuthorizedKeys, timestamp };
export default __exports;
