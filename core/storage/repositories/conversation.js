"use strict";

// Conversation repository: session tails, message chain, calls and the surface
// / trajectory projections built from them. Store.run keeps the op-name facade.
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

  // ---- sessions ----

  listSessions({ workspace_id, includeDeleted, includeDiscarded, includeFlow } = {}) {
    let sql = "SELECT * FROM sessions WHERE 1=1";
    const params = [];
    let i = 0;
    if (!includeDeleted) { sql += " AND deleted_at IS NULL"; }
    if (!includeDiscarded) { sql += " AND discarded_at IS NULL"; }
    if (!includeFlow) { sql += " AND (kind IS NULL OR kind != 'flow')"; }
    if (workspace_id != null) { sql += ` AND workspace_id=$${++i}`; params.push(workspace_id); }
    sql += " ORDER BY updated_at DESC";
    return this.db.prepare(sql).all(...params);
  }

  getSession({ id }) { return this.store._get("sessions", id); }

  createSession(data) {
    return this.store._create("sessions", data, [
      "workspace_id", "kind", "name", "description", "activity",
      "profile_id", "profile_source", "profile_snapshot", "profile_hash",
      "tail_message_id", "discarded_at", "deleted_at",
    ]);
  }

  updateSession({ id, ...d }) {
    return this.store._update("sessions", id, d, [
      "name", "description", "activity", "tail_message_id", "discarded_at",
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
    return this.store._update("sessions", id, { deleted_at: "now" }, ["deleted_at"]);
  }

  // 硬删：清掉本尾巴独有的消息、调用与会话级记录；共享前缀由其它尾巴保留。
  async _deleteSessionTree(id, seen) {
    if (seen.has(id)) return { id };
    seen.add(id);
    const own = new Set((await this.chain(id)).map((m) => m.id));
    const others = (await this.listSessions({ includeDeleted: true, includeDiscarded: true, includeFlow: true }))
      .filter((s) => s.id !== id);
    for (const other of others) {
      for (const m of await this.chain(other.id)) own.delete(m.id);
    }
    for (const messageId of own) await this.deleteMessage({ id: messageId });
    await this.store.repos.subagent.deleteForSession(id);
    await this.db.prepare("DELETE FROM token_anchors WHERE session_id=$1").run(id);
    await this.db.prepare("DELETE FROM tool_result_prunes WHERE message_id=$1").run(id);
    return this.store._delete("sessions", id);
  }

  async restoreSession({ id }) {
    return this.store._update("sessions", id, { deleted_at: null }, ["deleted_at"]);
  }

  // From a message on this tail's chain, derive a new tail sharing its prefix.
  async branchSession({ session_id, from_message_id }) {
    return this._serial(async () => {
      const parent = await this.getSession({ id: session_id });
      if (!parent) throw new Error("session not found: " + session_id);
      if (parent.deleted_at != null) throw new Error("session is in trash: " + session_id);
      const history = await this.chain(session_id);
      if (!history.some((m) => m.id === from_message_id)) {
        throw new Error("branch point is not in this conversation: " + from_message_id);
      }
      const id = await this.store._nextId("sessions");
      const cols = [
        "id", "workspace_id", "kind", "name", "tail_message_id",
      ];
      const vals = [id, parent.workspace_id, parent.kind, parent.name, from_message_id];
      for (const c of ["description", "activity", "profile_id", "profile_source", "profile_snapshot", "profile_hash"]) {
        if (parent[c] !== undefined && parent[c] !== null) { cols.push(c); vals.push(parent[c]); }
      }
      await this.store._insertRow("sessions", cols, vals);
      return this.getSession({ id });
    });
  }

  // A discarded tail is superseded: no more messages, hidden from session.list.
  async discardSession({ session_id }) {
    return this._serial(async () => {
      const row = await this.getSession({ id: session_id });
      if (!row) throw new Error("session not found: " + session_id);
      if (row.discarded_at != null) throw new Error("session is already discarded: " + session_id);
      await this.db.prepare("UPDATE sessions SET discarded_at=now(), updated_at=now() WHERE id=$1").run(session_id);
      return this.getSession({ id: session_id });
    });
  }

  // ---- message chain ----

  // Oldest-first path from the session's tail back to the chain head.
  async chain(session_id) {
    const session = await this.getSession({ id: session_id });
    if (!session || session.tail_message_id == null) return [];
    const out = [];
    const seen = new Set();
    let cursor = session.tail_message_id;
    while (cursor != null && !seen.has(cursor)) {
      seen.add(cursor);
      const row = await this.db.prepare("SELECT * FROM messages WHERE id=$1").get(cursor);
      if (!row) break;
      out.push(row);
      cursor = row.prev_message_id;
    }
    return out.reverse();
  }

  async tailInfo({ session_id }) {
    const history = await this.chain(session_id);
    const tail = history[history.length - 1] || null;
    const lastUser = [...history].reverse().find((m) => m.role === "user") || null;
    return {
      tail_message_id: tail ? tail.id : null,
      last_user_message_id: lastUser ? lastUser.id : null,
    };
  }

  // Grouping context for the next step. A resumed user tail inherits its turn.
  async startGroup({ session_id }) {
    const history = await this.chain(session_id);
    const last = history[history.length - 1];
    const resume = last && last.role === "user";
    return {
      turnId: resume ? last.turn_id : null,
      stepId: resume ? last.step_id : null,
      turnSeq: resume ? last.turn_seq : (history.reduce((max, m) => Math.max(max, m.turn_seq || 0), 0) + 1),
      stepSeq: resume ? last.step_seq : 0,
      tailMessageId: last ? last.id : null,
    };
  }

  nextGroup({ group }) {
    return Object.assign({}, group, { stepId: null, stepSeq: group.stepSeq + 1 });
  }

  // Append one message to the tail and move the session's tail pointer.
  async appendMessage({ session_id, group, role, content, thought, tool_call_id, source }) {
    return this._serial(async () => {
      const session = await this.getSession({ id: session_id });
      if (!session) throw new Error("session not found: " + session_id);
      if (session.discarded_at != null || session.deleted_at != null) {
        throw new Error("session is discarded or deleted: " + session_id);
      }
      const g = group && typeof group === "object" ? group : await this.startGroup({ session_id });
      const id = await this.store._nextId("messages");
      const turnId = g.turnId != null ? g.turnId : id;
      const stepId = g.stepId != null ? g.stepId : id;
      await this.store._insertRow("messages", [
        "id", "prev_message_id", "role", "content", "thought", "tool_call_id", "source",
        "turn_id", "step_id", "turn_seq", "step_seq",
      ], [
        id, session.tail_message_id, role, content == null ? null : String(content),
        thought == null ? null : String(thought), tool_call_id == null ? null : String(tool_call_id),
        source == null ? null : source, turnId, stepId, g.turnSeq, g.stepSeq,
      ]);
      g.turnId = turnId;
      g.stepId = stepId;
      g.tailMessageId = id;
      await this.db.prepare("UPDATE sessions SET tail_message_id=$1, updated_at=now() WHERE id=$2").run(id, session_id);
      const row = await this.getMessage({ id });
      this.store._notifyMessageAdded(row);
      return row;
    });
  }

  // Compatibility facade for `message.add`: accept a group directly, or derive
  // one from step_id / session_id.
  async addMessage(params) {
    let group = params.group;
    if (!group && params.step_id != null) {
      const first = await this.db.prepare("SELECT * FROM messages WHERE step_id=$1 ORDER BY id LIMIT 1").get(params.step_id);
      if (first) {
        group = { turnId: first.turn_id, stepId: first.step_id, turnSeq: first.turn_seq, stepSeq: first.step_seq };
      }
    }
    if (!group && params.session_id != null) group = await this.startGroup({ session_id: params.session_id });
    return this.appendMessage(Object.assign({}, params, { group }));
  }

  getMessage({ id }) {
    return this.db.prepare("SELECT * FROM messages WHERE id=$1").get(id);
  }

  async listMessages({ step_id, session_id }) {
    const rows = session_id != null
      ? (await this.chain(session_id)).filter((m) => m.step_id === step_id)
      : await this.db.prepare("SELECT * FROM messages WHERE step_id=$1 ORDER BY id").all(step_id);
    return rows.map((m, seq) => Object.assign({}, m, { seq }));
  }

  async getSessionPrompt({ session_id }) {
    const history = await this.chain(session_id);
    const first = history.find((m) => m.role === "system");
    return first ? first.content : null;
  }

  async deleteMessage({ id }) {
    const msg = await this.getMessage({ id });
    if (!msg) return;
    const callsToDel = await this.db.prepare("SELECT id FROM calls WHERE reply_id=$1").all(msg.id);
    await this.store.repos.subagent.deleteForMessage({
      message_id: msg.id,
      call_ids: callsToDel.map((c) => c.id),
    });
    await this.db.prepare("DELETE FROM calls WHERE reply_id=$1").run(msg.id);
    await this.db.prepare("DELETE FROM tool_result_prunes WHERE message_id=$1").run(msg.id);
    await this.db.prepare("DELETE FROM compaction_anchors WHERE covers_until_message_id=$1").run(msg.id);
    await this.store._delete("messages", id);
  }

  // ---- projections for UI read commands ----

  async listTurns({ session_id }) {
    const turns = new Map();
    for (const m of await this.chain(session_id)) {
      if (m.turn_id != null && !turns.has(m.turn_id)) {
        turns.set(m.turn_id, { id: m.turn_id, seq: m.turn_seq, status: "succeeded" });
      }
    }
    const list = [...turns.values()];
    const last = list[list.length - 1];
    if (last) {
      const pending = await this.db.prepare(
        "SELECT 1 FROM calls c JOIN messages m ON m.id=c.reply_id WHERE m.turn_id=$1 AND c.status='pending' LIMIT 1"
      ).get(last.id);
      if (pending) last.status = "running";
    }
    return list;
  }

  async listSteps({ turn_id }) {
    const rows = await this.db.prepare(
      "SELECT step_id, MIN(step_seq) AS seq, MIN(id) AS id FROM messages WHERE turn_id=$1 AND step_id IS NOT NULL GROUP BY step_id ORDER BY seq, id"
    ).all(turn_id);
    const list = rows.map((r) => ({ id: r.step_id, seq: r.seq, status: "succeeded" }));
    const last = list[list.length - 1];
    if (last) {
      const pending = await this.db.prepare(
        "SELECT 1 FROM calls c JOIN messages m ON m.id=c.reply_id WHERE m.step_id=$1 AND c.status='pending' LIMIT 1"
      ).get(last.id);
      if (pending) last.status = "running";
    }
    return list;
  }

  getStep({ id }) {
    const row = this.db.prepare(
      "SELECT step_id AS id, MIN(step_seq) AS seq FROM messages WHERE step_id=$1 GROUP BY step_id"
    ).get(id);
    return row || undefined;
  }

  // Find the session whose tail chain owns a message (for subagent backlinks).
  async sessionForMessage({ message_id }) {
    for (const s of await this.listSessions({ includeDeleted: true, includeDiscarded: true, includeFlow: true })) {
      if ((await this.chain(s.id)).some((m) => m.id === message_id)) return s;
    }
    return null;
  }

  // ---- compaction anchors ----

  async addCompactionAnchor({ covers_until_message_id, summary, trigger }) {
    return this._serial(async () => {
      const id = await this.store._nextId("compaction_anchors");
      await this.store._insertRow("compaction_anchors", [
        "id", "covers_until_message_id", "summary", "trigger",
      ], [id, covers_until_message_id, summary == null ? "" : String(summary), trigger || null]);
      return this.store._get("compaction_anchors", id);
    });
  }

  async listCompactionAnchors({ session_id } = {}) {
    const rows = await this.db.prepare(
      "SELECT * FROM compaction_anchors ORDER BY covers_until_message_id DESC, id DESC"
    ).all();
    if (session_id == null) return rows;
    const chain = await this.chain(session_id);
    const byId = new Map(chain.map((m) => [m.id, m]));
    return rows.filter((r) => byId.has(r.covers_until_message_id));
  }

  // UI read shape for `session.compactions`.
  async listCompactionRecords({ session_id }) {
    const anchors = await this.listCompactionAnchors({ session_id });
    const chain = await this.chain(session_id);
    const index = new Map(chain.map((m, i) => [m.id, i]));
    return anchors.map((a) => {
      const at = index.get(a.covers_until_message_id);
      const covered = at == null ? [] : chain.slice(0, at + 1);
      const turnSeqs = new Set(covered.map((m) => m.turn_seq));
      return {
        id: a.id,
        status: "succeeded",
        trigger: a.trigger || "manual",
        summary: a.summary,
        upToMessageId: a.covers_until_message_id,
        upToTurnSeq: at == null ? null : chain[at].turn_seq,
        turns: turnSeqs.size,
        createdAt: a.created_at,
      };
    });
  }

  // Visible history: the chain up to the tail, truncated after the nearest
  // reachable compaction anchor.
  async _visible({ session_id }) {
    const history = await this.chain(session_id);
    const anchors = await this.db.prepare(
      "SELECT * FROM compaction_anchors ORDER BY covers_until_message_id DESC, id DESC"
    ).all();
    const anchor = anchors.find((a) => history.some((m) => m.id === a.covers_until_message_id)) || null;
    const at = anchor ? history.findIndex((m) => m.id === anchor.covers_until_message_id) : -1;
    const visible = at < 0 ? history : history.slice(at + 1);
    const pruneRows = await this.db.prepare("SELECT message_id, content FROM tool_result_prunes").all();
    const prunes = new Map(pruneRows.map((r) => [r.message_id, r.content]));
    return { history, anchor, visible, prunes };
  }

  // Model replay surface: an optional checkpoint node, then visible messages
  // with tool_calls attached and tool results paired by call_id.
  async getSurface({ session_id }) {
    const { anchor, visible, prunes } = await this._visible({ session_id });
    const nodes = [];
    if (anchor) {
      nodes.push({
        seq: 0, kind: "checkpoint", id: null, turnSeq: null, originSessionId: session_id,
        source: null, message: compaction.checkpointMessage(anchor.summary),
      });
    }
    const callRows = await this.db.prepare(
      'SELECT id, reply_id, seq, call_id, name, "arguments" FROM calls ORDER BY reply_id, seq'
    ).all();
    const callsByReply = new Map();
    for (const c of callRows) {
      if (!callsByReply.has(c.reply_id)) callsByReply.set(c.reply_id, []);
      callsByReply.get(c.reply_id).push(c);
    }
    let pendingCallIds = [];
    visible.forEach((m, idx) => {
      const node = {
        seq: idx + 1, kind: "message", id: m.id, turnSeq: m.turn_seq,
        originSessionId: session_id, source: m.source || null,
      };
      if (m.role === "assistant") {
        const calls = callsByReply.get(m.id) || [];
        const message = { role: "assistant", content: m.content == null ? "" : m.content };
        if (calls.length) {
          pendingCallIds = calls.map((c) => String(c.call_id != null ? c.call_id : c.id));
          message.tool_calls = calls.map((c) => ({
            id: String(c.call_id != null ? c.call_id : c.id),
            type: "function",
            function: { name: c.name, arguments: c.arguments == null ? "{}" : String(c.arguments) },
          }));
        }
        node.message = message;
      } else if (m.role === "tool") {
        node.message = {
          role: "tool",
          tool_call_id: m.tool_call_id || (pendingCallIds.length ? pendingCallIds.shift() : ""),
          content: prunes.has(m.id) ? prunes.get(m.id) : (m.content == null ? "" : m.content),
        };
      } else {
        node.message = { role: m.role, content: m.content == null ? "" : m.content };
      }
      nodes.push(node);
    });
    return { nodes };
  }

  async getSessionHistory({ session_id }) {
    const surface = await this.getSurface({ session_id });
    const anchors = await this.listCompactionRecords({ session_id });
    return {
      messages: surface.nodes.map((node) => Object.assign(
        { id: node.kind === "checkpoint" ? node.seq : node.id, turnSeq: node.turnSeq, checkpoint: node.kind === "checkpoint" },
        node.message,
      )),
      compaction: anchors.length ? anchors[0] : null,
    };
  }

  // Trajectory panel: turns -> steps -> (messages + calls) from the visible chain.
  async getTrajectory({ session_id }) {
    const { visible } = await this._visible({ session_id });
    const results = new Map();
    for (const m of visible) {
      if (m.role === "tool" && m.tool_call_id != null) results.set(m.tool_call_id, m.content);
    }
    const turns = new Map();
    const steps = new Map();
    for (const m of visible) {
      if (m.turn_id == null) continue;
      if (!turns.has(m.turn_id)) {
        turns.set(m.turn_id, []);
        steps.set(m.turn_id, new Map());
      }
      turns.get(m.turn_id).push(m);
      if (m.step_id != null && !steps.get(m.turn_id).has(m.step_id)) {
        steps.get(m.turn_id).set(m.step_id, []);
      }
      if (m.step_id != null) steps.get(m.turn_id).get(m.step_id).push(m);
    }
    const out = [];
    for (const [turnId, turnMessages] of turns) {
      const stepOut = [];
      for (const [stepId, stepMessages] of steps.get(turnId)) {
        const calls = [];
        for (const m of stepMessages.filter((msg) => msg.role === "assistant")) {
          const cs = await this.db.prepare(
            'SELECT id, call_id, name, "arguments", description, status, result, error, category FROM calls WHERE reply_id=$1 ORDER BY seq'
          ).all(m.id);
          for (const c of cs) {
            calls.push({
              id: c.id, reply_id: c.reply_id, call_id: c.call_id, name: c.name,
              arguments: c.arguments, description: c.description, status: c.status,
              result: c.result != null ? _j(c.result) : (c.call_id != null ? results.get(c.call_id) ?? null : null),
              error: c.error, category: c.category,
            });
          }
        }
        stepOut.push({
          id: stepId, seq: stepMessages[0].step_seq, status: "succeeded",
          messages: stepMessages.filter((m) => m.role !== "tool").map((m, seq) => ({
            id: m.id, step_id: m.step_id, seq, role: m.role, content: m.content,
            thought: m.thought, source: m.source, tool_call_id: m.tool_call_id,
            created_at: m.created_at, updated_at: m.updated_at,
          })),
          calls,
        });
      }
      out.push({ id: turnId, seq: turnMessages[0].turn_seq, status: "succeeded", steps: stepOut });
    }
    return out;
  }

  // ---- calls ----

  async addCall(payload) {
    return this._serial(() => this._addCallUnlocked(payload));
  }

  async _addCallUnlocked({ reply_id, seq, name, description, arguments: args, status, category, call_id, result, error, id }) {
    const cid = id != null ? id : await this.store._nextId("calls");
    const argJson = args && typeof args === "object" ? JSON.stringify(args) : (args || "{}");
    const resultJson = result !== undefined && result !== null
      ? (typeof result === "string" ? result : JSON.stringify(result))
      : null;
    const cols = ["id", "reply_id", "seq", "name"]; const vals = [cid, reply_id, seq, name];
    if (call_id !== undefined && call_id !== null) { cols.push("call_id"); vals.push(String(call_id)); }
    if (description !== undefined) { cols.push("description"); vals.push(description); }
    cols.push('"arguments"'); vals.push(argJson);
    if (status !== undefined) { cols.push("status"); vals.push(status); }
    if (resultJson !== null) { cols.push("result"); vals.push(resultJson); }
    if (error !== undefined) { cols.push("error"); vals.push(error); }
    cols.push("category"); vals.push(category || "unknown");
    await this.store._insertRow("calls", cols, vals);
    return this.getCall({ id: cid });
  }

  _callRow(row) {
    if (!row) return row;
    row.arguments = _j(row.arguments);
    if (row.result != null) row.result = _j(row.result);
    return row;
  }

  async getCall({ id }) {
    const row = await this.db.prepare(
      'SELECT id, reply_id, seq, call_id, name, description, "arguments", status, result, error, category, created_at, updated_at FROM calls WHERE id=$1'
    ).get(id);
    return this._callRow(row);
  }

  async listCallsByReply({ reply_id }) {
    const rows = await this.db.prepare(
      'SELECT id, reply_id, seq, call_id, name, description, "arguments", status, result, error, category, created_at, updated_at FROM calls WHERE reply_id=$1 ORDER BY seq'
    ).all(reply_id);
    return rows.map((r) => this._callRow(r));
  }

  async updateCall({ id, status, error, result }) {
    return this._serial(async () => {
      const resultJson = result !== undefined && result !== null
        ? (typeof result === "string" ? result : JSON.stringify(result))
        : null;
      const sets = []; const vals = []; let i = 1;
      if (status !== undefined) { sets.push(`status=$${i++}`); vals.push(status); }
      if (error !== undefined) { sets.push(`error=$${i++}`); vals.push(error); }
      if (resultJson !== null) { sets.push(`result=$${i++}`); vals.push(resultJson); }
      if (sets.length) {
        sets.push("updated_at=now()"); vals.push(id);
        await this.db.prepare(`UPDATE calls SET ${sets.join(", ")} WHERE id=$${i}`).run(...vals);
      }
      return this.getCall({ id });
    });
  }

  async deleteCall({ id }) {
    return this.store._delete("calls", id);
  }
}

export { ConversationRepository };
export default { ConversationRepository };
