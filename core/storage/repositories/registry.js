"use strict";

// Registry repository: legacy tool/skill rows and their many-to-many links.
// These tables are UI/index data only; runtime tool and skill definitions come
// from tools/ and the skill filesystem.
class RegistryRepository {
  constructor(store) {
    this.store = store;
    this.db = store.db;
  }

  // ---- tools ----

  listTools() { return this.store._list("tools"); }
  getTool({ id }) { return this.store._get("tools", id); }
  createTool(data) { return this.store._create("tools", data, ["name", "description", "schema_json", "path"]); }
  updateTool({ id, ...d }) { return this.store._update("tools", id, d, ["name", "description", "schema_json", "path"]); }
  async deleteTool({ id }) {
    await this.db.prepare("DELETE FROM tool_skills WHERE tool_id=$1").run(id);
    return this.store._delete("tools", id);
  }

  // ---- skills ----

  listSkills() { return this.store._list("skills"); }
  getSkill({ id }) { return this.store._get("skills", id); }
  createSkill(data) { return this.store._create("skills", data, ["name", "description", "prompt", "path"]); }
  updateSkill({ id, ...d }) { return this.store._update("skills", id, d, ["name", "description", "prompt", "path"]); }
  async deleteSkill({ id }) {
    await this.db.prepare("DELETE FROM tool_skills WHERE skill_id=$1").run(id);
    return this.store._delete("skills", id);
  }

  // ---- tool <-> skill links ----

  async linkToolSkill({ tool_id, skill_id }) {
    try {
      await this.db.prepare("INSERT INTO tool_skills (tool_id, skill_id) VALUES ($1,$2)").run(tool_id, skill_id);
    } catch (e) {
      if (!/unique/i.test(String(e.message))) throw e;
    }
    return { tool_id, skill_id };
  }

  unlinkToolSkill({ tool_id, skill_id }) {
    return this.db.prepare("DELETE FROM tool_skills WHERE tool_id=$1 AND skill_id=$2").run(tool_id, skill_id);
  }

  listSkillsForTool({ tool_id }) {
    return this.db.prepare(
      "SELECT skills.id, skills.name, skills.description, skills.prompt, skills.path, skills.created_at, skills.updated_at FROM skills JOIN tool_skills ON tool_skills.skill_id=skills.id WHERE tool_skills.tool_id=$1"
    ).all(tool_id);
  }

  listToolsForSkill({ skill_id }) {
    return this.db.prepare(
      "SELECT tools.id, tools.name, tools.description, tools.schema_json, tools.path, tools.created_at, tools.updated_at FROM tools JOIN tool_skills ON tool_skills.tool_id=tools.id WHERE tool_skills.skill_id=$1"
    ).all(skill_id);
  }
}

export { RegistryRepository };
export default { RegistryRepository };
