// 数据持久化存储引擎（真值：docs/foundation/storage/schema.md）
// 单文件存储于 ./data/store.db。pg-micro 没有 Windows 二进制，Windows 改用
// better-sqlite3 的 SQLite 兼容连接；两者走同一套仓库查询。
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { SCHEMA_STATEMENTS } from "./schema.js";
import { createRepositories } from "./repositories/index.js";
import { OPS } from "./repositories/op-map.js";

class Store {
  constructor(db) {
    this.db = db;
    this.repos = createRepositories(this);
    // 应用层分配 integer 主键（SELECT MAX(id)+1 再 INSERT）不是原子操作。单连接
    // pg-micro 下父子 turn 并发写会抢到同一个 id（UNIQUE constraint failed:
    // contents.id）。所有「取 id + 插行」走这条进程内串行链。
    this._writeChain = Promise.resolve();
  }

  async close() { await this.db.close(); }

  // 串行化一次「读-改-写」临界区（进程内互斥，不支持多进程）。
  _serial(task) {
    const run = this._writeChain.then(task, task);
    // 吞掉链上的错误，避免一次失败污染后续任务；错误仍会传给调用方。
    this._writeChain = run.then(() => undefined, () => undefined);
    return run;
  }

  // ---- observations ----
  // Lightweight listeners for facts another service projects (the goal driver
  // hears about newly persisted inputs and their sources). Listeners never
  // affect the write path.
  onMessageAdded(fn) {
    this._messageAddedListeners = this._messageAddedListeners || [];
    this._messageAddedListeners.push(fn);
  }

  _notifyMessageAdded(row) {
    for (const fn of this._messageAddedListeners || []) {
      try { fn(row); } catch (_) { /* observers never break a write */ }
    }
  }

  // ---- schema ----
  // Development-stage schema: SCHEMA_STATEMENTS is the current shape, applied
  // as idempotent CREATE IF NOT EXISTS. There is no legacy compatibility or
  // migration ledger; a schema change means editing the DDL and starting from
  // a fresh data/store.db.
  async _execSchema() {
    for (const sql of SCHEMA_STATEMENTS) await this.db.exec(sql);
  }

  // ---- 通用底层 ----
  async _nextId(table) {
    const row = await this.db.prepare(`SELECT COALESCE(MAX(id),0)+1 AS n FROM ${table}`).get();
    return Number(row.n);
  }
  async _get(table, id) {
    return this.db.prepare(`SELECT * FROM ${table} WHERE id=$1`).get(id);
  }
  async _list(table, where = {}, order) {
    const keys = Object.keys(where);
    let sql = `SELECT * FROM ${table}`;
    if (keys.length) sql += " WHERE " + keys.map((k, i) => `${k}=$${i + 1}`).join(" AND ");
    if (order) sql += ` ORDER BY ${order}`;
    return this.db.prepare(sql).all(...keys.map((k) => where[k]));
  }
  async _delete(table, id) {
    await this.db.prepare(`DELETE FROM ${table} WHERE id=$1`).run(id);
    return { id };
  }
  async _insertRow(table, cols, vals) {
    const sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map((_, i) => "$" + (i + 1)).join(", ")})`;
    await this.db.prepare(sql).run(...vals);
  }
  // 仅插入调用方提供的列（未提供的列回落到列默认值）
  async _create(table, data, allowed) {
    return this._serial(async () => {
      const id = data.id != null ? data.id : await this._nextId(table);
      const cols = ["id"]; const vals = [id];
      for (const c of allowed) {
        if (data[c] !== undefined) { cols.push(c); vals.push(data[c]); }
      }
      await this._insertRow(table, cols, vals);
      return this._get(table, id);
    });
  }
  // 仅更新白名单内的列，并刷新 updated_at
  async _update(table, id, data, allowed) {
    const cols = allowed.filter((c) => data[c] !== undefined);
    if (!cols.length) return this._get(table, id);
    const sql = `UPDATE ${table} SET ${cols.map((c, i) => `${c}=$${i + 1}`).join(", ")}, updated_at=now() WHERE id=$${cols.length + 1}`;
    await this.db.prepare(sql).run(...cols.map((c) => data[c]), id);
    return this._get(table, id);
  }

  // ================= workspace facade（实现见 repositories/workspace.js）=================
  listWorkspaces(p) { return this.repos.workspace.listWorkspaces(p); }
  getWorkspace(p) { return this.repos.workspace.getWorkspace(p); }
  createWorkspace(p) { return this.repos.workspace.createWorkspace(p); }
  updateWorkspace(p) { return this.repos.workspace.updateWorkspace(p); }
  deleteWorkspace(p) { return this.repos.workspace.deleteWorkspace(p); }

  // ================= 会话树 facade（实现见 repositories/conversation.js）=================
  listSessions(p) { return this.repos.conversation.listSessions(p); }
  getSession(p) { return this.repos.conversation.getSession(p); }
  createSession(p) { return this.repos.conversation.createSession(p); }
  updateSession(p) { return this.repos.conversation.updateSession(p); }
  getSessionProfile(p) { return this.repos.conversation.getSessionProfile(p); }
  setSessionProfile(p) { return this.repos.conversation.setSessionProfile(p); }
  deleteSession(p) { return this.repos.conversation.deleteSession(p); }
  restoreSession(p) { return this.repos.conversation.restoreSession(p); }

  addSessionFork(p) { return this.repos.conversation.addSessionFork(p); }
  getSessionFork(p) { return this.repos.conversation.getSessionFork(p); }
  listSessionForks(p) { return this.repos.conversation.listSessionForks(p); }
  deleteSessionFork(p) { return this.repos.conversation.deleteSessionFork(p); }
  getForkBoundary(p) { return this.repos.conversation.getForkBoundary(p); }
  forkSession(p) { return this.repos.conversation.forkSession(p); }

  // ================= compaction facade（实现见 repositories/compaction.js）=================
  startCompaction(p) { return this.repos.compaction.startCompaction(p); }
  succeedCompaction(p) { return this.repos.compaction.succeedCompaction(p); }
  failCompaction(p) { return this.repos.compaction.failCompaction(p); }
  getActiveCompaction(p) { return this.repos.compaction.getActiveCompaction(p); }
  listCompactions(p) { return this.repos.compaction.listCompactions(p); }

  // ---- context facade（实现见 repositories/context.js）----
  listToolMessages(p) { return this.repos.context.listToolMessages(p); }
  saveToolResultPrune(p) { return this.repos.context.saveToolResultPrune(p); }
  getTokenAnchor(p) { return this.repos.context.getTokenAnchor(p); }
  saveTokenAnchor(p) { return this.repos.context.saveTokenAnchor(p); }

  // ---- surface projection facade（实现见 repositories/conversation.js）----
  // 原始消息永不改写；tool 结果用 pruned 替换体，assistant 的 tool_calls
  // 从 calls 表还原并按步配对 call_id。
  _projectMessages(p) { return this.repos.conversation._projectMessages(p); }
  _ownSurfaceNodes(p) { return this.repos.conversation._ownSurfaceNodes(p); }
  _checkpointNode(p, originSessionId, turnSeq, summaryContent) {
    return this.repos.conversation._checkpointNode(p, originSessionId, turnSeq, summaryContent);
  }
  _hist(p, boundarySeq, seen) { return this.repos.conversation._hist(p, boundarySeq, seen); }
  getSurface(p) { return this.repos.conversation.getSurface(p); }
  getSessionHistory(p) { return this.repos.conversation.getSessionHistory(p); }

  // ---- conversation tree facade（实现见 repositories/conversation.js）----
  listTurns(p) { return this.repos.conversation.listTurns(p); }
  getTurn(p) { return this.repos.conversation.getTurn(p); }
  createTurn(p) { return this.repos.conversation.createTurn(p); }
  updateTurn(p) { return this.repos.conversation.updateTurn(p); }
  deleteTurn(p) { return this.repos.conversation.deleteTurn(p); }

  listSteps(p) { return this.repos.conversation.listSteps(p); }
  getStep(p) { return this.repos.conversation.getStep(p); }
  createStep(p) { return this.repos.conversation.createStep(p); }
  updateStep(p) { return this.repos.conversation.updateStep(p); }
  deleteStep(p) { return this.repos.conversation.deleteStep(p); }

  addContent(p) { return this.repos.conversation.addContent(p); }
  getContent(p) { return this.repos.conversation.getContent(p); }

  addMessage(p) { return this.repos.conversation.addMessage(p); }
  getMessage(p) { return this.repos.conversation.getMessage(p); }
  listMessages(p) { return this.repos.conversation.listMessages(p); }
  getSessionPrompt(p) { return this.repos.conversation.getSessionPrompt(p); }
  deleteMessage(p) { return this.repos.conversation.deleteMessage(p); }
  getTrajectory(p) { return this.repos.conversation.getTrajectory(p); }

  addCall(p) { return this.repos.conversation.addCall(p); }
  getCall(p) { return this.repos.conversation.getCall(p); }
  listCallsByReply(p) { return this.repos.conversation.listCallsByReply(p); }
  updateCall(p) { return this.repos.conversation.updateCall(p); }
  deleteCall(p) { return this.repos.conversation.deleteCall(p); }

  // ================= registry facade（实现见 repositories/registry.js）=================
  listTools(p) { return this.repos.registry.listTools(p); }
  createTool(p) { return this.repos.registry.createTool(p); }
  updateTool(p) { return this.repos.registry.updateTool(p); }
  deleteTool(p) { return this.repos.registry.deleteTool(p); }

  listSkills(p) { return this.repos.registry.listSkills(p); }
  createSkill(p) { return this.repos.registry.createSkill(p); }
  updateSkill(p) { return this.repos.registry.updateSkill(p); }
  deleteSkill(p) { return this.repos.registry.deleteSkill(p); }

  linkToolSkill(p) { return this.repos.registry.linkToolSkill(p); }
  unlinkToolSkill(p) { return this.repos.registry.unlinkToolSkill(p); }
  listSkillsForTool(p) { return this.repos.registry.listSkillsForTool(p); }
  listToolsForSkill(p) { return this.repos.registry.listToolsForSkill(p); }

  // ================= subagent facade（实现见 repositories/subagent.js）=================
  addSubagent(p) { return this.repos.subagent.addSubagent(p); }
  getSubagent(p) { return this.repos.subagent.getSubagent(p); }
  listSubagents(p) { return this.repos.subagent.listSubagents(p); }
  getSubagentByName(p) { return this.repos.subagent.getSubagentByName(p); }
  markSubagentDiscarded(p) { return this.repos.subagent.markSubagentDiscarded(p); }
  getSubagentBySettle(p) { return this.repos.subagent.getSubagentBySettle(p); }
  addSubagentPrompt(p) { return this.repos.subagent.addSubagentPrompt(p); }
  getSubagentPrompt(p) { return this.repos.subagent.getSubagentPrompt(p); }
  addSubagentSettle(p) { return this.repos.subagent.addSubagentSettle(p); }
  getSubagentSettle(p) { return this.repos.subagent.getSubagentSettle(p); }

  // ================= 供 handleCall 调用的操作分发 =================
  async run(op, p = {}) {
    const fn = OPS[op];
    if (typeof fn !== "function") throw new Error("unknown storage op: " + op);
    return fn(this, p);
  }
}

export async function createStore(options = {}) {
  const rawPath = options.path || process.env.STORE_PATH || "./data/store.db";
  const dbPath = resolve(process.cwd(), rawPath);
  mkdirSync(dirname(dbPath), { recursive: true });
  const engine = process.env.AGENT_STORAGE || (process.platform === "win32" ? "sqlite" : "pg-micro");
  let db;
  if (engine === "sqlite") {
    const { connectSqlite } = await import("./sqlite-engine.js");
    db = await connectSqlite(dbPath);
  } else if (engine === "pg-micro") {
    const { connect } = await import("pg-micro");
    db = await connect(dbPath);
  } else {
    throw new Error(`unknown storage engine: ${engine}`);
  }
  const store = new Store(db);
  await store._execSchema();
  return store;
}

export { Store };
