"use strict";

// Node assemble-system: build the session system prompt + skill catalog on the
// first turn and reuse the stored prompt afterwards.
import _mod0 from "./../../../skills/index.js";
const { isModelInvocable } = _mod0;
import { LANGUAGE_POLICY } from "./../../../translation.js";
import { renderSkillContent } from "./../../../../lib/skill-content/index.js";

export default async function run(input, ctx) {
  const { services, session, request } = ctx;
  const bare = ctx.bare === true;
  const settings = services.config.readSettings();
  const persist = session.persist && !bare;

  let system = persist ? await services.store.run("session.prompt", { session_id: session.id }) : null;
  // Bare is ephemeral by definition: every request assembles its prompt and
  // never emits system-prompt (the flat renderer treats it as a persisted-turn
  // event).
  const systemIsNew = bare || !system;
  let catalogMsg = null;

  let injectedPreloaded = [];
  if (systemIsNew) {
    const preloadedNames = bare || !services.skills
      ? []
      : (Array.isArray(ctx.preloadedSkills) ? ctx.preloadedSkills : []);
    const preloadedBlocks = [];
    const loadedNames = new Set();
    for (const name of preloadedNames) {
      const skill = await services.skills.get(name, { cwd: ctx.cwd });
      if (!skill || !isModelInvocable(skill)) {
        console.warn("[skills] preloaded skill unavailable: " + name);
        continue;
      }
      loadedNames.add(skill.name);
      preloadedBlocks.push(renderSkillContent(skill));
    }
    injectedPreloaded = [...loadedNames];
    const skills = bare
      ? []
      : (services.skills
        ? (await services.skills.list({ cwd: ctx.cwd })).filter((s) => isModelInvocable(s) && !loadedNames.has(s.name))
        : []);
    const assembled = services.context.assembleSystem({
      // 带 agentId 的会话由预设提供第一段身份；缺省时回退主档/全局 identity。
      identity: typeof ctx.identity === "string" && ctx.identity.trim()
        ? ctx.identity
        : settings.identity,
      persona: typeof ctx.persona === "string"
        ? ctx.persona
        : (typeof settings.persona === "string" ? settings.persona : ""),
      instructions: typeof ctx.instructions === "string"
        ? ctx.instructions
        : (typeof settings.instructions === "string" ? settings.instructions : ""),
      instancePolicy: typeof ctx.instancePolicy === "string" ? ctx.instancePolicy : "",
      languagePolicy: ctx.translateCfg && ctx.translateCfg.enabled ? LANGUAGE_POLICY : "",
      tools: bare ? [] : request.selected,
      executorMode: bare ? undefined : ctx.executorMode,
      sdkTools: bare ? [] : (request.sdkTools || []),
      cwd: ctx.cwd,
      model: request.model,
      skills,
      preloadedSkills: preloadedBlocks,
      catalogDescriptionMaxLength: settings.skills ? settings.skills.catalogDescriptionMaxLength : undefined,
      // Names must match the live resource tools; a server that is down is not
      // advertised, so the model never gets a name it cannot use.
      mcpResourceServers: services.mcp ? services.mcp.resourceServerNames() : [],
      mcpInstructions: services.mcp ? services.mcp.serverInstructions() : [],
    });
    system = assembled.system;
    if (!bare && assembled.block.length > 1) catalogMsg = assembled.block[1];
    if (!bare) ctx.emit({ type: "system-prompt", content: system });
  }

  ctx.system = system;
  ctx.systemIsNew = systemIsNew;
  ctx.catalogMsg = catalogMsg;
  if (systemIsNew) ctx.preloadedSkills = injectedPreloaded;
  return { output: system, next: "assemble-input" };
};
