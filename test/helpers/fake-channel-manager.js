"use strict";

// Minimal channel manager for core-side RPC/tool tests. The real manager
// lived in channels/manager.js and owned the platform connection; with channels
// running as independent services, core no longer owns that state. These tests
// exercise the RPC/tool projection layer, so they only need roster mechanics.

export function createFakeChannelManager(ids = []) {
  /** @type {Map<string, {instanceId: string, status: string, startedBy: string|null}>} */
  const rows = new Map();
  for (const id of ids) {
    rows.set(String(id), { instanceId: String(id), status: "stopped", startedBy: null });
  }
  const subscribers = new Set();

  const roster = () => [...rows.values()].map((row) => ({ ...row }));
  const notify = () => { for (const cb of subscribers) cb(roster()); };
  const unknown = (id) => {
    const known = [...rows.keys()];
    throw new Error(`unknown channel "${id}" (known: ${known.join(", ")})`);
  };
  const find = (id) => {
    const row = rows.get(String(id));
    if (!row) unknown(id);
    return row;
  };

  return {
    list: () => roster(),
    status: (id) => ({ ...find(id) }),
    start: (id, opts = {}) => {
      const row = find(id);
      row.status = "running";
      row.startedBy = opts.by || "model";
      notify();
      return { status: row.status, startedBy: row.startedBy };
    },
    stop: (id) => {
      const row = find(id);
      row.status = "stopped";
      row.startedBy = null;
      notify();
      return { status: row.status };
    },
    subscribe: (cb) => {
      subscribers.add(cb);
      cb(roster());
      return () => subscribers.delete(cb);
    },
    emit: () => notify(),
    setSink: () => {},
  };
}

export default { createFakeChannelManager };
