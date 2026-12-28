"use strict";

// Session-scoped event fan-out for multiple UI subscribers. Core owns the
// event source; transports only deliver frames. List events carry trimmed
// session rows; live events reuse the command's own event objects.

const LIST_FIELDS = [
  "id", "workspace_id", "kind", "name", "description", "activity",
  "profile_id", "tail_message_id", "discarded_at", "deleted_at", "created_at", "updated_at",
];

export function listSessionRow(row) {
  if (!row) return null;
  const out = {};
  for (const key of LIST_FIELDS) {
    if (row[key] !== undefined) out[key] = row[key];
  }
  return out;
}

export class SessionEvents {
  constructor() {
    this.subscribers = new Set();
    this.seq = 0;
  }

  subscribe(spec) {
    const sub = { ...spec };
    this.subscribers.add(sub);
    return () => this.subscribers.delete(sub);
  }

  nextSeq() {
    return ++this.seq;
  }

  publishSessionRow(row) {
    const session = listSessionRow(row);
    if (!session) return;
    const event = { type: "session.upsert", session };
    for (const sub of this.subscribers) {
      if (sub.sessionId != null) continue;
      if (sub.workspaceId != null && session.workspace_id != null
        && Number(sub.workspaceId) !== Number(session.workspace_id)) continue;
      sub.send(event);
    }
  }

  publish(sessionId, event, sourceUiId = null) {
    const seq = this.nextSeq();
    for (const sub of this.subscribers) {
      if (sub.watermark != null && seq <= sub.watermark) continue;
      if (sourceUiId && sub.uiId && sub.uiId === sourceUiId) continue;
      if (sub.sessionId == null || sessionId == null) continue;
      if (Number(sub.sessionId) !== Number(sessionId)) continue;
      sub.send(event);
    }
  }

  publishInteraction(event, sourceUiId = null) {
    const seq = this.nextSeq();
    for (const sub of this.subscribers) {
      if (sub.watermark != null && seq <= sub.watermark) continue;
      if (sourceUiId && sub.uiId && sub.uiId === sourceUiId) continue;
      if (sub.sessionId == null) continue;
      sub.send(event);
    }
  }
}

export default { SessionEvents, listSessionRow };
