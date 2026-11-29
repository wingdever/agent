"use strict";

// Compaction repository: compactions, their per-session seq allocator, and
// checkpoint metadata. The surface projection itself belongs to conversation.
class CompactionRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  // seq 与 messages.surface_seq 共用同一个 per-session 序列：一次压缩消耗一个
  // seq，作为摘要节点（checkpoint）在 surface 里的序号。
  // 读-改-写，调用方必须已在 store._serial 临界区内。
  async nextSessionSeq(sessionId) {
    const row = await this.db.prepare("SELECT next_seq FROM session_seq_counters WHERE session_id=$1").get(sessionId);
    const next = Number(row && row.next_seq != null ? row.next_seq : 0) + 1;
    if (row) {
      await this.db.prepare("UPDATE session_seq_counters SET next_seq=$1 WHERE session_id=$2").run(next, sessionId);
    } else {
      await this.store._insertRow("session_seq_counters", ["session_id", "next_seq"], [sessionId, next]);
    }
    return next;
  }

  _mapCompaction(row) {
    if (!row) return null;
    return {
      id: row.id,
      sessionId: row.session_id,
      seq: Number(row.seq),
      startSeq: Number(row.start_seq),
      endSeq: Number(row.end_seq),
      summaryContentId: row.summary_content_id == null ? null : Number(row.summary_content_id),
      trigger: row.trigger,
      provider: row.provider,
      model: row.model,
      status: row.status,
      error: row.error,
      boot: row.boot,
      createdAt: row.created_at,
      finishedAt: row.finished_at,
    };
  }

  // 开始一次压缩：分配 seq 并插入 running 行（持久锁）。此时区间尚未确定，
  // start_seq / end_seq 占位为 0，成功时再写入；因此只返回 id 与 seq。
  async startCompaction({ session_id, trigger, boot }) {
    return this.store._serial(async () => {
      const seq = await this.nextSessionSeq(session_id);
      const id = await this.store._nextId("compactions");
      await this.store._insertRow("compactions", [
        "id", "session_id", "seq", "start_seq", "end_seq", "trigger", "status", "boot",
      ], [id, session_id, seq, 0, 0, trigger || null, "running", boot || null]);
      return { id, seq };
    });
  }

  async succeedCompaction({ id, summary_content_id, start_seq, end_seq, provider, model }) {
    await this.db.prepare(
      "UPDATE compactions SET summary_content_id=$1, start_seq=$2, end_seq=$3, provider=$4, model=$5, status='succeeded', finished_at=now() WHERE id=$6"
    ).run(summary_content_id, start_seq, end_seq, provider || null, model || null, id);
    return this._mapCompaction(await this.store._get("compactions", id));
  }

  async failCompaction({ id, error }) {
    await this.db.prepare(
      "UPDATE compactions SET error=$1, status='failed', finished_at=now() WHERE id=$2"
    ).run(error == null ? null : String(error), id);
    return this._mapCompaction(await this.store._get("compactions", id));
  }

  async getActiveCompaction({ session_id, boot }) {
    const row = await this.db.prepare(
      "SELECT * FROM compactions WHERE session_id=$1 AND status='running' ORDER BY seq DESC LIMIT 1"
    ).get(session_id);
    if (!row) return null;
    if (boot != null && row.boot !== boot) return null;
    return this._mapCompaction(row);
  }

  // UI / 轨迹视图：全部压缩记录（含失败）。边界消息与轮次不落列，读时按
  // end_seq 在 messages 里定位；turn 数由区间内的消息反查。
  async listCompactions({ session_id }) {
    const rows = await this.db.prepare(
      "SELECT * FROM compactions WHERE session_id=$1 ORDER BY seq"
    ).all(session_id);
    const out = [];
    for (const row of rows) {
      const c = this._mapCompaction(row);
      const summary = c.summaryContentId == null ? null : await this.store._get("contents", c.summaryContentId);
      c.summary = summary ? summary.content : null;
      let boundary = null;
      let counted = null;
      if (c.status === "succeeded") {
        boundary = await this.db.prepare(
          "SELECT m.id, t.seq AS turn_seq FROM messages m JOIN steps s ON s.id=m.step_id JOIN turns t ON t.id=s.turn_id WHERE t.session_id=$1 AND m.surface_seq=$2"
        ).get(session_id, c.endSeq);
        counted = await this.db.prepare(
          "SELECT COUNT(DISTINCT t.seq) AS n FROM messages m JOIN steps s ON s.id=m.step_id JOIN turns t ON t.id=s.turn_id WHERE t.session_id=$1 AND m.surface_seq>=$2 AND m.surface_seq<=$3"
        ).get(session_id, c.startSeq, c.endSeq);
      }
      c.upToMessageId = boundary ? boundary.id : null;
      c.upToTurnSeq = boundary ? boundary.turn_seq : null;
      c.turns = counted ? Number(counted.n) : 0;
      out.push(c);
    }
    return out;
  }

  async listSucceeded({ session_id, up_to = null }) {
    return up_to == null
      ? this.db.prepare("SELECT * FROM compactions WHERE session_id=$1 AND status='succeeded' ORDER BY seq").all(session_id)
      : this.db.prepare("SELECT * FROM compactions WHERE session_id=$1 AND status='succeeded' AND end_seq<=$2 ORDER BY seq").all(session_id, up_to);
  }

  // Hard-delete a session's compaction rows, summary bodies and seq allocator.
  async deleteForSession(session_id) {
    const comps = await this.db.prepare("SELECT id, summary_content_id FROM compactions WHERE session_id=$1").all(session_id);
    for (const c of comps) {
      if (c.summary_content_id != null) await this.store._delete("contents", c.summary_content_id);
    }
    await this.db.prepare("DELETE FROM compactions WHERE session_id=$1").run(session_id);
    await this.db.prepare("DELETE FROM session_seq_counters WHERE session_id=$1").run(session_id);
  }
}

export { CompactionRepository };
export default { CompactionRepository };
