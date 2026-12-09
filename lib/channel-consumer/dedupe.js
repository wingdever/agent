"use strict";

// Event idempotency for the core-side channel listener.
//
// Platforms re-deliver events (no ack, retry after timeout, connection flap).
// A re-delivered event that re-runs a turn doubles token spend, so the listener
// must answer "have I already claimed this event id?".
//
// This is the consumer-side copy: core has no notion of platform events beyond
// the id carried on each SSE frame, so the state lives here rather than in a
// shared package. persistOn "commit" keeps an in-flight event replayable after
// a process crash — only a completed turn becomes durable as "seen".

import fs from "fs";
import path from "path";

/**
 * @param {{capacity?: number, ttlMs?: number, now?: () => number, file?: string|null,
 *          persistOn?: "claim"|"commit"}} [options]
 */
export function createDedupe({
  capacity = 2000,
  ttlMs = 24 * 60 * 60 * 1000,
  now = Date.now,
  file = null,
  persistOn = "claim",
} = {}) {
  if (persistOn !== "claim" && persistOn !== "commit") {
    throw new TypeError(`dedupe persistOn must be "claim" or "commit"`);
  }
  /** @type {Map<string, number>} */
  const seen = new Map();
  /** @type {Set<string>} */
  const pending = new Set();
  const stats = { claimed: 0, duplicates: 0, evicted: 0 };

  if (file) load();

  function prune() {
    const cutoff = now() - ttlMs;
    for (const [id, at] of seen) {
      if (at <= cutoff) {
        seen.delete(id);
        stats.evicted++;
      } else {
        break;
      }
    }
    while (seen.size > capacity) {
      seen.delete(seen.keys().next().value);
      stats.evicted++;
    }
  }

  function claim(eventId) {
    const id = String(eventId || "");
    if (!id) throw new TypeError("claim requires a non-empty eventId");
    prune();
    if (seen.has(id) || pending.has(id)) {
      stats.duplicates++;
      return false;
    }
    stats.claimed++;
    if (persistOn === "claim") {
      seen.set(id, now());
      prune();
      if (file) persist();
    } else {
      pending.add(id);
    }
    return true;
  }

  function commit(eventId) {
    const id = String(eventId || "");
    if (!id) return false;
    pending.delete(id);
    if (persistOn === "commit") {
      seen.set(id, now());
      prune();
      if (file) persist();
    }
    return true;
  }

  function release(eventId) {
    const id = String(eventId || "");
    if (!id) return false;
    pending.delete(id);
    if (persistOn === "claim" && seen.delete(id) && file) persist();
    return true;
  }

  function isPending(eventId) {
    return pending.has(String(eventId || ""));
  }

  function has(eventId) {
    const id = String(eventId || "");
    return seen.has(id) || pending.has(id);
  }

  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const [id, at] of parsed.entries || []) {
        if (Number.isFinite(at)) seen.set(id, at);
      }
      prune();
    } catch (_) {
      // missing or corrupt state is not fatal: a fresh file re-claims events
    }
  }

  function persist() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = file + ".tmp";
      fs.writeFileSync(temp, JSON.stringify({ version: 1, entries: [...seen] }));
      fs.renameSync(temp, file);
    } catch (_) {
      // persistence is best effort; in-memory dedupe still holds for this run.
    }
  }

  return {
    claim,
    commit,
    release,
    isPending,
    has,
    stats,
    size: () => seen.size + pending.size,
    _seen: seen,
  };
}

export default { createDedupe };
