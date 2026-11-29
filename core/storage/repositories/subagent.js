"use strict";

// Subagent repository: delegation rows and their prompt/settle links. The
// conversation repository still owns the messages those links point at.
class SubagentRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  // 一次委派一行。agent_name 是模型侧名称，同父唯一（schema 上的 UNIQUE 索引承担）。
  async addSubagent({ sub_sess_id, par_sess_id, agent_name, delivery }) {
    await this.store._insertRow(
      "subagents",
      ["sub_sess_id", "par_sess_id", "agent_name", "delivery"],
      [sub_sess_id, par_sess_id, agent_name, delivery === "caller" ? "caller" : "parent"],
    );
    return this.getSubagent({ sub_sess_id });
  }

  getSubagent({ sub_sess_id }) {
    return this.db.prepare("SELECT * FROM subagents WHERE sub_sess_id=$1").get(sub_sess_id);
  }

  listSubagents({ par_sess_id }) {
    return this.db.prepare("SELECT * FROM subagents WHERE par_sess_id=$1").all(par_sess_id);
  }

  getSubagentByName({ par_sess_id, agent_name }) {
    return this.db.prepare("SELECT * FROM subagents WHERE par_sess_id=$1 AND agent_name=$2").get(par_sess_id, agent_name);
  }

  markSubagentDiscarded({ sub_sess_id }) {
    return this.db.prepare("UPDATE subagents SET discarded_at=now() WHERE sub_sess_id=$1").run(sub_sess_id);
  }

  async deleteForSession(session_id) {
    await this.db.prepare("DELETE FROM subagents WHERE sub_sess_id=$1 OR par_sess_id=$1").run(session_id);
  }

  async addSubagentPrompt({ call_id, prompt_id }) {
    await this.store._insertRow("subagent_prompts", ["call_id", "prompt_id"], [call_id, prompt_id]);
    return { call_id, prompt_id };
  }

  getSubagentPrompt({ call_id }) {
    return this.db.prepare("SELECT * FROM subagent_prompts WHERE call_id=$1").get(call_id);
  }

  async addSubagentSettle({ output_id, settle_id }) {
    await this.store._insertRow("subagent_settles", ["output_id", "settle_id"], [output_id, settle_id]);
    return { output_id, settle_id };
  }

  getSubagentSettle({ settle_id }) {
    return this.db.prepare("SELECT * FROM subagent_settles WHERE settle_id=$1").get(settle_id);
  }

  // 反查：给定父会话结算消息 id，找出产生它的子会话 id。
  // 分步查（pg-micro 不支持 JOIN ON 里引用外层别名的标量子查询）：
  // settle_id -> output_id -> 子会话 session_id -> subagents 行。
  async getSubagentBySettle({ settle_id }) {
    const link = await this.db.prepare("SELECT output_id FROM subagent_settles WHERE settle_id=$1").get(settle_id);
    if (!link || link.output_id == null) return undefined;
    const owner = await this.db.prepare(
      "SELECT t.session_id FROM messages m JOIN steps s ON s.id=m.step_id JOIN turns t ON t.id=s.turn_id WHERE m.id=$1"
    ).get(link.output_id);
    if (!owner) return undefined;
    return this.db.prepare("SELECT * FROM subagents WHERE sub_sess_id=$1").get(owner.session_id);
  }

  // Remove links that point at a message or its calls before the message is
  // deleted (pg-micro has no enforced foreign keys).
  async deleteForMessage({ message_id, call_ids = [] }) {
    for (const callId of call_ids) {
      await this.db.prepare("DELETE FROM subagent_prompts WHERE call_id=$1").run(callId);
    }
    await this.db.prepare("DELETE FROM subagent_prompts WHERE prompt_id=$1").run(message_id);
    await this.db.prepare("DELETE FROM subagent_settles WHERE output_id=$1 OR settle_id=$1").run(message_id);
  }
}

export { SubagentRepository };
export default { SubagentRepository };
