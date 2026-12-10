"use strict";

// Per-instance history reader cache. Storage access is independent of the
// connection listener: disconnecting a service must not close the reader, and
// a storage-only instance can be read without any HTTP endpoint.

import { createChannelHistoryReader } from "./reader.js";

export function createChannelHistoryManager({
  targets = [],
  adapterFactory,
  log = () => {},
} = {}) {
  const byId = new Map(targets.filter((t) => t && t.id).map((t) => [String(t.id), t]));
  const readers = new Map();

  function readerFor(instanceId) {
    const id = String(instanceId);
    if (readers.has(id)) return readers.get(id);
    const target = byId.get(id);
    if (!target || !target.historyFile) return null;
    const reader = createChannelHistoryReader({
      file: target.historyFile,
      archiveDir: target.archiveDir || null,
      adapterFactory,
      log,
    });
    readers.set(id, reader);
    return reader;
  }

  function available(instanceId) {
    return Boolean(readerFor(instanceId));
  }

  async function rows(instanceId, conversationKey, limit) {
    const reader = readerFor(instanceId);
    if (!reader) return [];
    try { return await reader.rows(instanceId, conversationKey, limit); }
    catch (err) { log(`[channel-history-manager] read ${instanceId} failed: ${(err && err.message) || err}`); return []; }
  }

  async function contextMessages(instanceId, conversationKey, limit) {
    const reader = readerFor(instanceId);
    if (!reader) return [];
    try { return await reader.contextMessages(instanceId, conversationKey, limit); }
    catch (err) { log(`[channel-history-manager] read ${instanceId} failed: ${(err && err.message) || err}`); return []; }
  }

  async function conversations(instanceId, limit) {
    const reader = readerFor(instanceId);
    if (!reader) return [];
    try { return await reader.conversations(instanceId, limit); }
    catch (err) { log(`[channel-history-manager] read ${instanceId} failed: ${(err && err.message) || err}`); return []; }
  }

  function close(instanceId) {
    const id = String(instanceId);
    const reader = readers.get(id);
    if (reader) reader.close();
    readers.delete(id);
  }

  function closeAll() {
    for (const reader of readers.values()) reader.close();
    readers.clear();
  }

  return { readerFor, available, rows, contextMessages, conversations, close, closeAll };
}

export default { createChannelHistoryManager };
