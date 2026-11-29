"use strict";

import fs from "fs";
import path from "path";
import _mod0 from "./../../skills/index.js";
const { isUserInvocable, isModelInvocable, isSkillName } = _mod0;
import { loadNodes, listEngineNames, DEFAULT_ENGINE, loopsConfig } from "./../../loops/index.js";
import { MAIN_PROFILE_ID, loadAgentProfile } from "./../../../lib/agent-profile/index.js";

const ID_PATTERN = /^[a-z][a-z0-9-]*$/;
const noParams = { type: "object", properties: {}, additionalProperties: false };
const byProfile = {
  type: "object",
  properties: { id: { type: "string" } },
  additionalProperties: false,
};

function resolveProfileId(value) {
  const id = String(value || "").trim() || MAIN_PROFILE_ID;
  if (!ID_PATTERN.test(id)) throw new Error(`invalid agent id "${id}"`);
  return id;
}

function loopsSnapshot(core, { id = MAIN_PROFILE_ID, agentsDir = loopsConfig.DEFAULT_AGENTS_DIR } = {}) {
  const nodesMap = loadNodes();
  const nodes = [];
  const builtins = [];
  for (const node of nodesMap.values()) {
    nodes.push({ id: node.id, type: node.type, next: node.next, hooks: node.hooks });
    if (node.type === "builtin") builtins.push(node.id);
  }
  const coreNodeIds = nodes.filter((n) => n.type !== "builtin").map((n) => n.id);
  const allNodeIds = nodes.map((n) => n.id);
  const settings = core.config.readSettings();
  let translateEnabled = !!(settings.translate && settings.translate.enabled);
  if (id !== MAIN_PROFILE_ID) {
    try {
      const profile = loadAgentProfile(id, { agentsDir });
      translateEnabled = !!(profile.translate && profile.translate.enabled);
    } catch (_) {
      // An unreadable bot falls back to its empty overlay; loops.get still
      // returns the node list so the editor can report the broken profile.
    }
  }
  return {
    id,
    engines: listEngineNames(),
    currentEngine: DEFAULT_ENGINE,
    defaultEngine: DEFAULT_ENGINE,
    nodes,
    builtins,
    hooks: loopsConfig.readLoops(id, { agentsDir }),
    translateEnabled,
    coreNodeIds,
    allNodeIds,
  };
}

function skillEntry(skill) {
  return {
    name: skill.name,
    description: skill.description,
    whenToUse: skill.whenToUse != null ? skill.whenToUse : null,
    provider: skill.provider != null ? skill.provider : "unknown",
    source: skill.source != null ? skill.source : (skill.provider != null ? skill.provider : "unknown"),
    modelInvocable: isModelInvocable(skill),
  };
}

export default function defineCatalogCommands(
  rpc,
  { agentsDir = loopsConfig.DEFAULT_AGENTS_DIR } = {}
) {
  rpc.define({
    name: "models.fetch",
    params: {
      type: "object",
      properties: { baseurl: { type: "string" }, apikey: { type: "string" } },
      required: ["baseurl"],
      additionalProperties: false,
    },
    handler: (core, params) => core.model.fetchModels(params.baseurl, params.apikey),
  });

  rpc.define({
    name: "models.capabilities",
    params: {
      type: "object",
      properties: { provider: { type: "string" }, model: { type: "string" } },
      required: ["model"],
      additionalProperties: false,
    },
    handler: (core, params) => core.model.capabilities(params),
  });

  rpc.define({
    name: "models.contextWindow",
    params: {
      type: "object",
      properties: {
        provider: { type: "string" },
        model: { type: "string" },
        settings: { type: "object" },
      },
      additionalProperties: false,
    },
    handler: (core, params) => ({
      model: params.model || null,
      contextWindow: core.config.resolveContextWindow(params),
    }),
  });

  rpc.define({
    name: "skills.list",
    params: {
      type: "object",
      properties: { cwd: { type: "string" } },
      additionalProperties: false,
    },
    handler: async (core, params) => {
      const cwd = params.cwd || process.cwd();
      if (!core.skills) return [];
      const skills = await core.skills.list({ cwd });
      return skills.filter((s) => isUserInvocable(s)).map(skillEntry);
    },
  });

  rpc.define({
    name: "skills.get",
    params: {
      type: "object",
      properties: { name: { type: "string" }, cwd: { type: "string" } },
      required: ["name"],
      additionalProperties: false,
    },
    handler: async (core, params) => {
      const cwd = params.cwd || process.cwd();
      if (!isSkillName(params.name)) throw new Error(`invalid skill name "${params.name}"`);
      const skill = core.skills ? await core.skills.get(params.name, { cwd }) : null;
      if (!skill || !isUserInvocable(skill)) throw new Error(`skill "${params.name}" is not available`);
      return Object.assign(skillEntry(skill), {
        content: skill.content != null ? skill.content : "",
        resourceBase: skill.resourceBase || null,
      });
    },
  });

  rpc.define({
    name: "tools.list",
    params: noParams,
    handler: (core) => core.tools.listFunctions(),
  });

  const loopsView = (core, id) => {
    const snapshot = loopsSnapshot(core, { id, agentsDir });
    const { coreNodeIds, allNodeIds, ...view } = snapshot;
    return view;
  };

  rpc.define({
    name: "loops.get",
    params: byProfile,
    handler: (core, params) => loopsView(core, resolveProfileId(params && params.id)),
  });

  rpc.define({
    name: "loops.list",
    params: byProfile,
    handler: (core, params) => loopsView(core, resolveProfileId(params && params.id)),
  });

  rpc.define({
    name: "loops.upsert",
    params: {
      type: "object",
      properties: {
        id: { type: "string" },
        payload: {
          type: "object",
          properties: {
            id: { type: "string" },
            hooks: { type: "array" },
          },
          additionalProperties: false,
        },
      },
      required: ["payload"],
      additionalProperties: false,
    },
    handler: (core, params) => {
      const payload = params.payload || {};
      const id = resolveProfileId(params.id || payload.id);
      if (id !== MAIN_PROFILE_ID && !fs.existsSync(path.join(agentsDir, id, "config.json"))) {
        throw new Error(`unknown agent "${id}": create the profile before writing its hooks`);
      }
      const snapshot = loopsSnapshot(core, { id, agentsDir });
      const hooks = payload.hooks != null ? payload.hooks : [];
      loopsConfig.validateHooks(hooks, snapshot.coreNodeIds, snapshot.allNodeIds);
      loopsConfig.writeLoops(hooks, id, { agentsDir });
      return { ok: true, id, hooks };
    },
  });

  rpc.define({
    name: "fs.read",
    params: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
    handler: (core, params) => {
      const p = String(params.path || "");
      if (!p) throw new Error("fs.read requires path");
      const MAX = 200000;
      try {
        const stat = fs.statSync(p);
        if (stat.isDirectory()) return { path: p, isDirectory: true, content: "" };
        const size = stat.size;
        const content = fs.readFileSync(p, "utf8");
        return {
          path: p,
          isDirectory: false,
          truncated: size > MAX,
          content: content.length > MAX ? content.slice(0, MAX) : content,
        };
      } catch (e) {
        throw new Error("fs.read failed: " + (e.message || e));
      }
    },
  });
};
