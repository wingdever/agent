"use strict";

// Control-plane audit repository. Rows are append-only; no update/delete path
// is exposed because an audit that can be edited is not an audit.
class ControlRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  recordAudit(data) {
    return this.store._create("control_audit", data, [
      "actor_kind", "actor_id", "session_id", "profile_id",
      "command", "kind", "risk", "params_json", "status", "error",
      "result_summary", "confirmation_id",
    ]);
  }

  listAudit({ limit = 50 } = {}) {
    const n = Math.max(1, Math.min(500, Number(limit) || 50));
    return this.db.prepare("SELECT * FROM control_audit ORDER BY id DESC LIMIT $1").all(n);
  }
}

export { ControlRepository };
export default { ControlRepository };
