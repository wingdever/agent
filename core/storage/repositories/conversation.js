"use strict";

// Conversation repository: sessions, forks, turns, steps, messages, calls,
// contents and the surface projection built from them. Store.run keeps the
// legacy op names as a compatibility facade; new conversation storage work
// belongs here, not in store.js.
import compaction from "../../compaction.js";
import { parseJson as _j } from "../codec.js";

class ConversationRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  _serial(task) {
    return this.store._serial(task);
  }

  // ---- workspaces are addressed through sessions but owned by Store ----

  listSessions({ workspace_id, includeDeleted } = {}) {
    let sql = "SELECT * FROM sessions WHERE 1=1";
    const params = [];
    let i = 0;
    if (!includeDeleted) { sql += " AND deleted_at IS NULL"; }
    if (workspace_id != null) { sql += ` AND workspace_id=$${++i}`; params.push(workspace_id); }
    sql += " ORDER BY updated_at DESC";
    return this.db.prepare(sql).all(...params);
  }

  getSession({ id }) { return this.store._get("sessions", id); }

  createSession(data) {
    return this.store._create("sessions", data, [
      "workspace_id", "kind", "name", "description", "activity",
      "profile_id", "profile_source", "profile_snapshot", "profile_hash",
    ]);
  }

  updateSession({ id, ...d }) {
    return this.store._update("sessions", id, d, [
      "name", "description", "activity",
      "profile_id", "profile_source", "profile_snapshot", "profile_hash",
    ]);
  }

  getSessionProfile({ id }) {
    return this.db.prepare(
      "SELECT profile_id, profile_source, profile_snapshot, profile_hash FROM sessions WHERE id=$1"
    ).get(id);
  }

  async setSessionProfile({ id, profile_id, profile_source, profile_snapshot, profile_hash }) {
    await this.db.prepare(
      "UPDATE sessions SET profile_id=$1, profile_source=$2, profile_snapshot=$3, profile_hash=$4, updated_at=now() WHERE id=$5"
    ).run(profile_id || null, profile_source || null, profile_snapshot || null, profile_hash || null, id);
    return this.getSessionProfile({ id });
  }

  async deleteSession({ id, hard } = {}) {
    if (hard) return this._deleteSessionTree(id, new Set());
    // 默认软删除：标记 deleted_at，保留 turns 供回溯恢复
    return this.store._update("sessions", id, { deleted_at: "now" }, ["deleted_at"]);
  }

  // 硬删：先沿 session_forks 递归删掉后代会话，再清本会话的全部行。
  // pg-micro 不强制外键，所有级联都在这里手工完成。
  async _deleteSessionTree(id, seen) {
    if (seen.has(id)) return { id };
    seen.add(id);
    const children = await this.db.prepare(
      "SELECT child_session_id FROM session_forks WHERE parent_session_id=$1"
    ).all(id);
    for (const row of children) await this._deleteSessionTree(row.child_session_id, seen);

    const turns = await this.listTurns({ session_id: id });
    for (const t of turns) await this.deleteTurn({ id: t.id });
    // 手工清理子代理委派记录（作为子会话或被委派方）。关联行里指向本会话
    // 消息的 prompt/settle 随上面的 deleteMessage 已清；这里只补 subagents 本身。
    await this.store.repos.subagent.deleteForSession(id);
    // 压缩记录与其摘要正文、per-session 序号缓存
    await this.store.repos.compaction.deleteForSession(id);
    // fork 继承点：本会话作为子或父的行都清掉，避免指向已删除的会话。
    await this.db.prepare("DELETE FROM session_forks WHERE child_session_id=$1 OR parent_session_id=$1").run(id);
    return this.store._delete("sessions", id);
  }

  async restoreSession({ id }) {
    return this.store._update("sessions", id, { deleted_at: null }, ["deleted_at"]);
  }

  // ---- session forks ----

  async addSessionFork({ child_session_id, parent_session_id, parent_boundary_seq }) {
    await this.store._insertRow("session_forks", [
      "child_session_id", "parent_session_id", "parent_boundary_seq",
    ], [child_session_id, parent_session_id, parent_boundary_seq]);
    return this.getSessionFork({ child_session_id });
  }

  getSessionFork({ child_session_id }) {
    return this.db.prepare("SELECT * FROM session_forks WHERE child_session_id=$1").get(child_session_id);
  }

  listSessionForks({ parent_session_id }) {
    return this.db.prepare("SELECT * FROM session_forks WHERE parent_session_id=$1").all(parent_session_id);
  }

  async deleteSessionFork({ child_session_id }) {
    await this.db.prepare("DELETE FROM session_forks WHERE child_session_id=$1").run(child_session_id);
    return { child_session_id };
  }

  // fork 继承点：最后一个已完成轮次的最后一条消息的 surface_seq。
  // 在途与尚未开始的轮次不进入继承范围；没有已完成轮次时返回 0。
  async getForkBoundary({ session_id }) {
    const row = await this.db.prepare(
      "SELECT MAX(m.surface_seq) AS boundary FROM turns t JOIN steps s ON s.turn_id=t.id JOIN messages m ON m.step_id=s.id WHERE t.session_id=$1 AND t.status NOT IN ('pending','running')"
    ).get(session_id);
    return row && row.boundary != null ? Number(row.boundary) : 0;
  }

  // 从历史边界派生子会话：不复制父历史，只记录继承边界。
  // boundary 为 "before-last-user" 时取最后一条 user 之前一条消息的 surface_seq，
  // 便于以原 user 输入重新开始本轮；数值取该 surface_seq；缺省取已完成轮次末尾。
  async forkSession({ session_id, boundary }) {
    const parent = await this.getSession({ id: session_id });
    if (!parent) throw new Error("session not found: " + session_id);
    let seq;
    if (boundary === "before-last-user") {
      const own = await this._ownSurfaceNodes(session_id);
      let at = -1;
      for (let i = own.length - 1; i >= 0; i--) {
        if (own[i].message.role === "user") { at = i; break; }
      }
      seq = at <= 0 ? 0 : Number(own[at - 1].seq);
    } else if (boundary != null && /^\d+$/.test(String(boundary))) {
      seq = Number(boundary);
    } else {
      seq = await this.getForkBoundary({ session_id });
    }
    const child = await this.createSession({
      workspace_id: parent.workspace_id,
      kind: parent.kind,
      name: parent.name,
      description: parent.description,
      activity: parent.activity,
      profile_id: parent.profile_id,
      profile_source: parent.profile_source,
      profile_snapshot: parent.profile_snapshot,
      profile_hash: parent.profile_hash,
    });
    await this.addSessionFork({
      child_session_id: child.id,
      parent_session_id: parent.id,
      parent_boundary_seq: seq,
    });
    return child;
  }

  // ---- turns ----

  listTurns({ session_id }) { return this.store._list("turns", { session_id }, "seq"); }
  getTurn({ id }) { return this.store._get("turns", id); }
  createTurn(data) { return this.store._create("turns", data, ["session_id", "seq", "status"]); }
  updateTurn({ id, ...d }) { return this.store._update("turns", id, d, ["status"]); }
  async deleteTurn({ id }) {
    const steps = await this.store._list("steps", { turn_id: id });
    for (const s of steps) await this.deleteStep({ id: s.id });
    return this.store._delete("turns", id);
  }

  // ---- steps ----

  listSteps({ turn_id }) { return this.store._list("steps", { turn_id }, "seq"); }
  getStep({ id }) { return this.store._get("steps", id); }
  createStep(data) { return this.store._create("steps", data, ["turn_id", "seq", "status"]); }
  updateStep({ id, ...d }) { return this.store._update("steps", id, d, ["status"]); }
  async deleteStep({ id }) {
    const msgs = await this.store._list("messages", { step_id: id });
    for (const m of msgs) await this.deleteMessage({ id: m.id });
    return this.store._delete("steps", id);
  }

  // ---- contents ----

  addContent(data) { return this.store._create("contents", data, ["content"]); }
  getContent({ id }) { return this.store._get("contents", id); }

  // ---- messages（content 与 thought 分别存于 contents，经 content_id / thought_id 关联）----

  async addMessage({ step_id, seq, role, content, thought, session_id, source }) {
    return this._serial(async () => {
      // surface_seq 与 compactions.seq 共用一个 per-session 序列；调用方通常
      // 直接传 session_id，测试/旧调用则从 step -> turn 反查。
      let sid = session_id;
      if (sid == null) {
        const owner = await this.db.prepare(
          "SELECT t.session_id FROM steps s JOIN turns t ON t.id=s.turn_id WHERE s.id=$1"
        ).get(step_id);
        sid = owner ? owner.session_id : null;
      }
      const surfaceSeq = sid != null ? await this.store.repos.compaction.nextSessionSeq(sid) : 0;
      // content_id / thought_id 可空：仅当对应内容存在时才建 contents 行
      let content_id = null;
      if (content != null) {
        content_id = await this.store._nextId("contents");
        await this.store._insertRow("contents", ["id", "content"], [content_id, content]);
      }
      let thought_id = null;
      if (thought != null) {
        thought_id = await this.store._nextId("contents");
        await this.store._insertRow("contents", ["id", "content"], [thought_id, thought]);
      }
      const id = await this.store._nextId("messages");
      const cols = ["id", "step_id", "seq", "surface_seq", "role", "content_id", "thought_id"];
      const vals = [id, step_id, seq, surfaceSeq, role, content_id, thought_id];
      if (source != null) { cols.push("source"); vals.push(source); }
      await this.store._insertRow("messages", cols, vals);
      const row = await this.getMessage({ id });
      this.store._notifyMessageAdded(row);
      return row;
    });
  }

  async getMessage({ id }) {
    return this.db.prepare(
      "SELECT messages.id, messages.step_id, messages.seq, messages.role, messages.source, messages.content_id, messages.thought_id, contents.content, thought_content.content AS thought, messages.created_at, messages.updated_at FROM messages LEFT JOIN contents ON contents.id=messages.content_id LEFT JOIN contents thought_content ON thought_content.id=messages.thought_id WHERE messages.id=$1"
    ).get(id);
  }

  async listMessages({ step_id }) {
    return this.db.prepare(
      "SELECT messages.id, messages.step_id, messages.seq, messages.role, messages.source, messages.content_id, messages.thought_id, contents.content, thought_content.content AS thought, messages.created_at, messages.updated_at FROM messages LEFT JOIN contents ON contents.id=messages.content_id LEFT JOIN contents thought_content ON thought_content.id=messages.thought_id WHERE messages.step_id=$1 ORDER BY messages.seq"
    ).all(step_id);
  }

  // 会话级 system prompt：返回该 session 最早落库的 system 消息内容。
  // 每轮都会复制一份同样的内容，因此取任意一份都相同；按 turn/step/message 顺序取最早。
  async getSessionPrompt({ session_id }) {
    const row = await this.db.prepare(
      "SELECT contents.content FROM turns JOIN steps ON steps.turn_id=turns.id JOIN messages ON messages.step_id=steps.id JOIN contents ON contents.id=messages.content_id WHERE turns.session_id=$1 AND messages.role='system' ORDER BY turns.seq ASC, steps.seq ASC, messages.seq ASC LIMIT 1"
    ).get(session_id);
    return row ? row.content : null;
  }

  async deleteMessage({ id }) {
    const msg = await this.store._get("messages", id);
    if (!msg) return;
    const callsToDel = await this.db.prepare("SELECT id, result_id FROM calls WHERE reply_id=$1").all(msg.id);
    // 手工清理子代理关联行（pg-micro 不强制 FK，ON DELETE CASCADE 为空文）。
    // 该消息可能是委派 tool_call 的宿主、子会话首条 prompt、或结算/输出消息。
    await this.store.repos.subagent.deleteForMessage({
      message_id: msg.id,
      call_ids: callsToDel.map((c) => c.id),
    });
    for (const c of callsToDel) if (c.result_id != null) await this.store._delete("contents", c.result_id);
    await this.db.prepare("DELETE FROM calls WHERE reply_id=$1").run(msg.id);
    if (msg.thought_id != null) await this.store._delete("contents", msg.thought_id);
    await this.store._delete("messages", id);
    if (msg.content_id != null) return this.store._delete("contents", msg.content_id);
  }

  // 轨迹面板：返回 turns -> steps -> (messages + calls) 的树，供前端时间线渲染。
  async getTrajectory({ session_id }) {
    const turns = await this.listTurns({ session_id });
    const out = [];
    for (const turn of turns) {
      const steps = await this.listSteps({ turn_id: turn.id });
      const stepOut = [];
      for (const step of steps) {
        const messages = await this.listMessages({ step_id: step.id });
        const calls = [];
        for (const m of messages) {
          const cs = await this.db.prepare(
            "SELECT id, call_id, name, arguments, description, status, result_id, error, category FROM calls WHERE reply_id=$1 ORDER BY seq"
          ).all(m.id);
          for (const c of cs) {
            let result = null;
            if (c.result_id != null) {
              const rc = await this.db.prepare("SELECT content FROM contents WHERE id=$1").get(c.result_id);
              result = rc ? rc.content : null;
            }
            calls.push({
              id: c.id, call_id: c.call_id, name: c.name, arguments: c.arguments,
              description: c.description, status: c.status, result, error: c.error, category: c.category,
            });
          }
        }
        stepOut.push({ id: step.id, seq: step.seq, status: step.status, messages, calls });
      }
      out.push({ id: turn.id, seq: turn.seq, status: turn.status, steps: stepOut });
    }
    return out;
  }

  // ---- calls（工具调用，arguments 为 text 原文；result 存于 contents）----

  async addCall(payload) {
    return this._serial(() => this._addCallUnlocked(payload));
  }

  async _addCallUnlocked({ reply_id, seq, name, description, arguments: args, status, category, call_id, result, error, id }) {
    let result_id = null;
    if (result !== undefined && result !== null) {
      result_id = await this.store._nextId("contents");
      const rc = typeof result === "string" ? result : JSON.stringify(result);
      await this.store._insertRow("contents", ["id", "content"], [result_id, rc]);
    }
    const cid = id != null ? id : await this.store._nextId("calls");
    const argJson = args && typeof args === "object" ? JSON.stringify(args) : (args || "{}");
    const cols = ["id", "reply_id", "seq", "name"]; const vals = [cid, reply_id, seq, name];
    if (call_id !== undefined && call_id !== null) { cols.push("call_id"); vals.push(String(call_id)); }
    if (description !== undefined) { cols.push("description"); vals.push(description); }
    cols.push('"arguments"'); vals.push(argJson);
    if (status !== undefined) { cols.push("status"); vals.push(status); }
    if (result_id !== null) { cols.push("result_id"); vals.push(result_id); }
    if (error !== undefined) { cols.push("error"); vals.push(error); }
    cols.push("category"); vals.push(category || "unknown");
    await this.store._insertRow("calls", cols, vals);
    return this.getCall({ id: cid });
  }

  _callRow(row) {
    if (!row) return row;
    row.arguments = _j(row.arguments);
    // `result` is only present when the SELECT joined calls.result_id. Keep it
    // parsed here so UI history can replay tool-specific projections (e.g.
    // present's file cards) without a second contents lookup.
    if (row.result != null) row.result = _j(row.result);
    return row;
  }

  async getCall({ id }) {
    const row = await this.db.prepare(
      'SELECT id, reply_id, seq, call_id, name, description, "arguments", status, result_id, error, category, created_at, updated_at FROM calls WHERE id=$1'
    ).get(id);
    return this._callRow(row);
  }

  async listCallsByReply({ reply_id }) {
    const rows = await this.db.prepare(
      'SELECT c.id, c.reply_id, c.seq, c.call_id, c.name, c.description, c."arguments", c.status, c.result_id, c.error, c.category, c.created_at, c.updated_at, r.content AS result FROM calls c LEFT JOIN contents r ON r.id=c.result_id WHERE c.reply_id=$1 ORDER BY c.seq'
    ).all(reply_id);
    return rows.map((r) => this._callRow(r));
  }

  async updateCall({ id, status, error, result }) {
    return this._serial(async () => {
      let result_id;
      if (result !== undefined) {
        result_id = await this.store._nextId("contents");
        const rc = typeof result === "string" ? result : JSON.stringify(result);
        await this.store._insertRow("contents", ["id", "content"], [result_id, rc]);
      }
      const sets = []; const vals = []; let i = 1;
      if (status !== undefined) { sets.push(`status=$${i++}`); vals.push(status); }
      if (error !== undefined) { sets.push(`error=$${i++}`); vals.push(error); }
      if (result_id !== undefined && result_id !== null) { sets.push(`result_id=$${i++}`); vals.push(result_id); }
      if (sets.length) {
        sets.push("updated_at=now()"); vals.push(id);
        await this.db.prepare(`UPDATE calls SET ${sets.join(", ")} WHERE id=$${i}`).run(...vals);
      }
      return this.getCall({ id });
    });
  }

  async deleteCall({ id }) {
    const call = await this.store._get("calls", id);
    if (call && call.result_id != null) await this.store._delete("contents", call.result_id);
    return this.store._delete("calls", id);
  }

  // ---- surface projection（原始消息永不改写；tool 结果用 pruned 替换体）----

  async _projectMessages({ session_id }) {
    const rows = await this.db.prepare(
      'SELECT t.id AS turn_id, t.seq AS turn_seq, s.id AS step_id, s.seq AS step_seq, m.id AS message_id, m.seq AS msg_seq, m.surface_seq, m.role, m.source AS msg_source, c.content AS content, p.content AS pruned FROM turns t JOIN steps s ON s.turn_id=t.id JOIN messages m ON m.step_id=s.id LEFT JOIN contents c ON c.id=m.content_id LEFT JOIN tool_result_prunes p ON p.message_id=m.id WHERE t.session_id=$1 ORDER BY t.seq, s.seq, m.seq'
    ).all(session_id);
    const callRows = await this.db.prepare(
      'SELECT c.id, c.reply_id, c.seq, c.call_id, c.name, c."arguments" FROM calls c JOIN messages m ON m.id=c.reply_id JOIN steps s ON s.id=m.step_id JOIN turns t ON t.id=s.turn_id WHERE t.session_id=$1 ORDER BY c.reply_id, c.seq'
    ).all(session_id);
    const callsByReply = new Map();
    for (const c of callRows) {
      if (!callsByReply.has(c.reply_id)) callsByReply.set(c.reply_id, []);
      callsByReply.get(c.reply_id).push(c);
    }
    const messages = [];
    let stepId = null;
    let pendingCallIds = [];
    for (const r of rows) {
      if (r.step_id !== stepId) { stepId = r.step_id; pendingCallIds = []; }
      if (r.role === "system") {
        messages.push({ id: r.message_id, surfaceSeq: Number(r.surface_seq), turnSeq: r.turn_seq, role: "system", source: r.msg_source || null, content: r.content == null ? "" : r.content });
        continue;
      }
      if (r.role === "user") {
        messages.push({ id: r.message_id, surfaceSeq: Number(r.surface_seq), turnSeq: r.turn_seq, role: "user", source: r.msg_source || null, content: r.content == null ? "" : r.content });
      } else if (r.role === "assistant") {
        const msg = { id: r.message_id, surfaceSeq: Number(r.surface_seq), turnSeq: r.turn_seq, role: "assistant", source: r.msg_source || null, content: r.content == null ? "" : r.content };
        const calls = callsByReply.get(r.message_id) || [];
        if (calls.length) {
          pendingCallIds = calls.map((c) => String(c.call_id != null ? c.call_id : c.id));
          msg.tool_calls = calls.map((c) => ({
            id: String(c.call_id != null ? c.call_id : c.id),
            type: "function",
            function: { name: c.name, arguments: c.arguments == null ? "{}" : String(c.arguments) },
          }));
        }
        messages.push(msg);
      } else if (r.role === "tool") {
        const toolCallId = pendingCallIds.length ? pendingCallIds.shift() : "";
        messages.push({
          id: r.message_id,
          surfaceSeq: Number(r.surface_seq),
          turnSeq: r.turn_seq,
          role: "tool",
          source: r.msg_source || null,
          tool_call_id: toolCallId,
          content: r.pruned != null ? r.pruned : (r.content == null ? "" : r.content),
        });
      }
    }
    return messages;
  }

  // 单个会话自己的 surface 节点：append-origin 消息（无 system），带 originSessionId。
  // 节点 seq 是 per-session 的，跨会话复用同一个数值，定位一律用 (originSessionId, seq)。
  async _ownSurfaceNodes(session_id) {
    const messages = await this._projectMessages({ session_id });
    return messages
      .filter((m) => m.role !== "system")
      .sort((a, b) => a.surfaceSeq - b.surfaceSeq)
      .map((m) => ({
        seq: m.surfaceSeq,
        kind: "message",
        id: m.id,
        turnSeq: m.turnSeq == null ? null : Number(m.turnSeq),
        originSessionId: session_id,
        // `source` is replay metadata (who produced the input), not a provider
        // field: compaction/token pricing read only role/content/calls.
        source: m.source || null,
        message: Object.assign(
          { role: m.role, content: m.content },
          m.tool_calls ? { tool_calls: m.tool_calls } : {},
          m.tool_call_id ? { tool_call_id: m.tool_call_id } : {},
        ),
      }));
  }

  async _checkpointNode(row, originSessionId, turnSeq, summaryContent) {
    const content = summaryContent != null
      ? summaryContent
      : ((await this.store._get("contents", row.summary_content_id)) || {}).content;
    return {
      seq: Number(row.seq),
      kind: "checkpoint",
      id: null,
      turnSeq: turnSeq == null ? null : Number(turnSeq),
      originSessionId,
      compactionId: row.id,
      message: { role: "user", content: compaction.frameCheckpoint(content == null ? "" : content) },
    };
  }

  // 历史回放（fork 感知）。boundarySeq 非空表示「父侧冻结」：只取该会话
  // 截至该 seq 的历史，用于 fork 子会话重建继承段。
  //
  // 基础序列 = 继承段 + 本会话消息，然后按 seq 顺序应用本会话的成功压缩：
  // 有 fork 记录时 start_seq 记 0，表示从整段历史的头部替换；否则按
  // [originSessionId, seq] 定位区间端点（surface_seq 是 per-session 的，会跨会话撞号）。
  async _hist(sessionId, boundarySeq, seen) {
    const key = sessionId + "@" + (boundarySeq == null ? "live" : boundarySeq);
    if (seen.has(key)) throw new Error("session fork cycle detected at session " + sessionId);
    seen.add(key);
    if (boundarySeq === 0) return [];

    const own = await this._ownSurfaceNodes(sessionId);
    const scoped = boundarySeq == null ? own : own.filter((node) => node.seq <= boundarySeq);

    let rows = await this.store.repos.compaction.listSucceeded({
      session_id: sessionId,
      up_to: boundarySeq,
    });

    // start_seq = 0 的压缩从整段历史头部替换，已经吸收继承段与更早的压缩：
    // 只保留这一行，也不再访问父会话。
    const latest = rows.length ? rows[rows.length - 1] : null;
    const absorbsAll = latest != null && Number(latest.start_seq) === 0;
    if (absorbsAll) rows = [latest];

    const fork = absorbsAll ? null : await this.getSessionFork({ child_session_id: sessionId });
    const inherited = fork
      ? await this._hist(fork.parent_session_id, Number(fork.parent_boundary_seq), seen)
      : [];
    const nodes = [...inherited, ...scoped];

    for (const row of rows) {
      const startSeq = Number(row.start_seq);
      const endSeq = Number(row.end_seq);
      const startIdx = startSeq === 0
        ? 0
        : nodes.findIndex((node) => node.originSessionId === sessionId && node.seq === startSeq);
      const endIdx = nodes.findIndex((node) => node.originSessionId === sessionId && node.seq === endSeq);
      if (startIdx === -1 || endIdx === -1 || startIdx > endIdx) continue;
      const summary = row.summary_content_id == null ? null : await this.store._get("contents", row.summary_content_id);
      if (!summary) continue;
      nodes.splice(
        startIdx,
        endIdx - startIdx + 1,
        await this._checkpointNode(row, sessionId, nodes[endIdx].turnSeq, summary.content),
      );
    }
    return nodes;
  }

  // 模型可见历史：fork 子会话 = 继承段 + 本会话消息。
  async getSurface({ session_id }) {
    return { nodes: await this._hist(session_id, null, new Set()) };
  }

  // Convenience projection for tests/tools: flat surface messages + latest
  // successful compaction summary.
  async getSessionHistory({ session_id }) {
    const surface = await this.getSurface({ session_id });
    const succeeded = (await this.store.listCompactions({ session_id })).filter((c) => c.status === "succeeded");
    return {
      messages: surface.nodes.map((node) => Object.assign(
        { id: node.kind === "checkpoint" ? node.seq : node.id, turnSeq: node.turnSeq, checkpoint: node.kind === "checkpoint" },
        node.message,
      )),
      compaction: succeeded.length ? succeeded[succeeded.length - 1] : null,
    };
  }
}

export { ConversationRepository };
export default { ConversationRepository };
