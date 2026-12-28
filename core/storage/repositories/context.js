"use strict";

// Context repository: deterministic tool-result prunes and token-meter
// anchors. Both are per-session context bookkeeping, not conversation rows.
class ContextRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  // ---- tool-result pruner（模型无关的确定性裁剪，原始消息不动）----

  async listToolMessages({ session_id }) {
    const chain = await this.store.repos.conversation.chain(session_id);
    return chain
      .filter((m) => m.role === "tool")
      .map((m) => ({ turn_seq: m.turn_seq, message_id: m.id, content: m.content || "" }));
  }

  async saveToolResultPrune({ message_id, content, chars_before, chars_after }) {
    await this.db.prepare("DELETE FROM tool_result_prunes WHERE message_id=$1").run(message_id);
    await this.db.prepare(
      "INSERT INTO tool_result_prunes (message_id, content, chars_before, chars_after) VALUES ($1,$2,$3,$4)"
    ).run(message_id, content, chars_before, chars_after);
    return { message_id };
  }

  // ---- token-meter usage anchor ----

  _mapAnchor(row) {
    if (!row) return null;
    return {
      sessionId: row.session_id,
      headerKey: row.header_key,
      headerTokens: Number(row.header_tokens),
      inputTokens: Number(row.input_tokens),
      assistantTokens: Number(row.assistant_tokens),
      usageTotal: Number(row.usage_total),
    };
  }

  async getTokenAnchor({ session_id }) {
    const row = await this.db.prepare("SELECT * FROM token_anchors WHERE session_id=$1").get(session_id);
    return this._mapAnchor(row);
  }

  async saveTokenAnchor({ session_id, header_key, header_tokens, input_tokens, assistant_tokens, usage_total }) {
    await this.db.prepare("DELETE FROM token_anchors WHERE session_id=$1").run(session_id);
    await this.db.prepare(
      "INSERT INTO token_anchors (session_id, header_key, header_tokens, input_tokens, assistant_tokens, usage_total) VALUES ($1,$2,$3,$4,$5,$6)"
    ).run(session_id, header_key, header_tokens, input_tokens, assistant_tokens, usage_total);
    return this.getTokenAnchor({ session_id });
  }
}

export { ContextRepository };
export default { ContextRepository };
