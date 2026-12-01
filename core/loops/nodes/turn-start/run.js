"use strict";

// Node turn-start: initialize the turn, session gates and tool/permission
// selection. This is the only node that claims the active session.
import path from "path";
import { readPermissions, applyProfilePermissions } from "./../../../permissions.js";
import _mod0 from "./../../../fs-policy.js";
const { readFsPolicy } = _mod0;
import { resolveExecutorMode, selectForExecutor } from "./../../../executor-mode.js";
import { reset as resetTodos } from "./../../../../lib/todo-state/index.js";

export default async function run(input, ctx) {
  const { agent, services, session, turn } = ctx;
  const bare = ctx.bare === true;
  // Delivery state for this turn lives on the instance; beginTurn already
  // installed it (node-graph owns opening and closing the turn).
  if (!bare && session.id) agent.setPlanMode(agent.turn.activity === "plan-mode");

  if (session.persist && !bare) {
    const gate = agent.gates.compacting.get(String(session.id));
    if (gate) await gate;
    agent.gates.activeSessions.add(String(session.id));
  }
  // Bare has no plan-mode, todo projection or queue: those belong to a
  // persisted session, not to a single request.
  if (!bare) resetTodos(agent);


  const settings = services.config.readSettings();
  // Profile-owned translation config wins for this turn; settings remain the
  // deployment credential source. A child profile carries enabled=false and
  // therefore never emits translation input/output even if hooks leak.
  const translate = ctx.translate && typeof ctx.translate === "object"
    ? Object.assign({}, settings.translate || {}, ctx.translate)
    : settings.translate;
  ctx.translateCfg = services.context.resolveTranslateConfig(Object.assign({}, settings, { translate }));

  ctx.executorMode = resolveExecutorMode();
  if (bare) {
    // tools=[] is a profile invariant, not a caller promise.
    ctx.request.selected = [];
    ctx.request.nestedToolNames = [];
    ctx.request.sdkTools = [];
    ctx.request.toolDefs = [];
    ctx.request.permissions = null;
    ctx.request.fsPolicy = null;
  } else {
    const selection = selectForExecutor(services.tools, ctx.toolNames, ctx.executorMode);
    ctx.request.selected = selection.selected;
    ctx.request.nestedToolNames = selection.nestedToolNames;
    ctx.request.sdkTools = selection.sdkTools;
    ctx.request.toolDefs = services.tools.defs(ctx.request.selected);
    ctx.request.permissions = applyProfilePermissions(
      readPermissions(),
      ctx.profile && ctx.profile.permissions && ctx.profile.permissions.tools,
    );
    ctx.request.fsPolicy = readFsPolicy();
  }

  const baseCwd = await services.context.resolveCwd(session.persist ? session.id : null);
  ctx.cwd = ctx.input.cwd ? path.resolve(baseCwd, ctx.input.cwd) : baseCwd;

  if (session.persist && !bare) {
    const turns = await services.store.run("turn.list", { session_id: session.id });
    turn.row = await services.store.run("turn.create", {
      session_id: session.id,
      seq: turns.length,
      status: "running",
    });
    turn.stepSeq = 0;
    // The instance carries the same row: a pause records the turn it belongs
    // to on the instance (docs/runtime/turn-pause.md §4.5).
    if (agent.turn) {
      agent.turn.row = turn.row;
      agent.turn.stepSeq = turn.stepSeq;
    }
  }

  return { output: ctx, next: "resolve-target" };
};
