"use strict";

// Storage op table: legacy string op names -> repository method. Keeping this
// map outside store.js makes Store a connection + primitives + facade only.
const OPS = {
  "workspace.list": (s) => s.repos.workspace.listWorkspaces(),
  "workspace.get": (s, p) => s.repos.workspace.getWorkspace(p),
  "workspace.create": (s, p) => s.repos.workspace.createWorkspace(p),
  "workspace.update": (s, p) => s.repos.workspace.updateWorkspace(p),
  "workspace.delete": (s, p) => s.repos.workspace.deleteWorkspace(p),

  "session.list": (s, p) => s.listSessions(p),
  "session.get": (s, p) => s.getSession(p),
  "session.create": (s, p) => s.createSession(p),
  "session.update": (s, p) => s.updateSession(p),
  "session.delete": (s, p) => s.deleteSession(p),
  "session.restore": (s, p) => s.restoreSession(p),
  "session.profile": (s, p) => s.getSessionProfile(p),
  "session.profile.set": (s, p) => s.setSessionProfile(p),
  "session.prompt": (s, p) => s.getSessionPrompt(p),
  "session.trajectory": (s, p) => s.getTrajectory(p),
  "session.fork": (s, p) => s.forkSession(p),
  "session.history": (s, p) => s.getSessionHistory(p),
  "session.surface": (s, p) => s.getSurface(p),
  "session.compactions": (s, p) => s.repos.compaction.listCompactions(p),

  "sessionFork.add": (s, p) => s.addSessionFork(p),
  "sessionFork.get": (s, p) => s.getSessionFork(p),
  "sessionFork.list": (s, p) => s.listSessionForks(p),
  "sessionFork.delete": (s, p) => s.deleteSessionFork(p),
  "sessionFork.boundary": (s, p) => s.getForkBoundary(p),

  "compaction.start": (s, p) => s.repos.compaction.startCompaction(p),
  "compaction.succeed": (s, p) => s.repos.compaction.succeedCompaction(p),
  "compaction.fail": (s, p) => s.repos.compaction.failCompaction(p),
  "compaction.active": (s, p) => s.repos.compaction.getActiveCompaction(p),

  "toolResultPrune.list": (s, p) => s.repos.context.listToolMessages(p),
  "toolResultPrune.save": (s, p) => s.repos.context.saveToolResultPrune(p),

  "tokenAnchor.get": (s, p) => s.repos.context.getTokenAnchor(p),
  "tokenAnchor.save": (s, p) => s.repos.context.saveTokenAnchor(p),


  "userJob.create": (s, p) => s.repos.jobs.createUserJob(p),
  "userJob.get": (s, p) => s.repos.jobs.getUserJob(p),
  "userJob.list": (s, p) => s.repos.jobs.listUserJobs(p),
  "userJob.complete": (s, p) => s.repos.jobs.completeUserJob(p),
  "userJob.kill": (s, p) => s.repos.jobs.killUserJob(p),

  "job.create": (s, p) => s.repos.jobs.createJob(p),
  "job.get": (s, p) => s.repos.jobs.getJob(p),
  "job.list": (s, p) => s.repos.jobs.listJobs(p),
  "job.complete": (s, p) => s.repos.jobs.completeJob(p),
  "job.kill": (s, p) => s.repos.jobs.killJob(p),
  "job.running": (s) => s.repos.jobs.listRunningJobs(),
  "job.fail": (s, p) => s.repos.jobs.failJob(p),

  "team.task.create": (s, p) => s.repos.team.createTeamTask(p),
  "team.task.get": (s, p) => s.repos.team.getTeamTask(p),
  "team.task.list": (s, p) => s.repos.team.listTeamTasks(p),
  "team.task.count": (s, p) => s.repos.team.countActiveTeamTasks(p),
  "team.task.cas": (s, p) => s.repos.team.casTeamTask(p),

  "schedule.create": (s, p) => s.repos.schedule.createSchedule(p),
  "schedule.get": (s, p) => s.repos.schedule.getSchedule(p),
  "schedule.list": (s) => s.repos.schedule.listSchedules(),
  "schedule.cas": (s, p) => s.repos.schedule.casSchedule(p),
  "schedule.delete": (s, p) => s.repos.schedule.deleteSchedule(p),

  "subagent.add": (s, p) => s.repos.subagent.addSubagent(p),
  "subagent.get": (s, p) => s.repos.subagent.getSubagent(p),
  "subagent.list": (s, p) => s.repos.subagent.listSubagents(p),
  "subagent.byName": (s, p) => s.repos.subagent.getSubagentByName(p),
  "subagent.discard": (s, p) => s.repos.subagent.markSubagentDiscarded(p),
  "subagent.bySettle": (s, p) => s.repos.subagent.getSubagentBySettle(p),
  "subagentPrompt.add": (s, p) => s.repos.subagent.addSubagentPrompt(p),
  "subagentPrompt.get": (s, p) => s.repos.subagent.getSubagentPrompt(p),
  "subagentSettle.add": (s, p) => s.repos.subagent.addSubagentSettle(p),
  "subagentSettle.get": (s, p) => s.repos.subagent.getSubagentSettle(p),

  "a2aInstance.create": (s, p) => s.repos.a2a.createA2AInstance(p),
  "a2aInstance.get": (s, p) => s.repos.a2a.getA2AInstance(p),
  "a2aInstance.list": (s) => s.repos.a2a.listA2AInstances(),

  "a2aContext.get": (s, p) => s.repos.a2a.getA2AContext(p),
  "a2aContext.create": (s, p) => s.repos.a2a.createA2AContext(p),
  "a2aContext.getOrCreate": (s, p) => s.repos.a2a.getOrCreateA2AContext(p),

  "a2aTask.create": (s, p) => s.repos.a2a.createA2ATask(p),
  "a2aTask.get": (s, p) => s.repos.a2a.getA2ATask(p),
  "a2aTask.list": (s, p) => s.repos.a2a.listA2ATasks(p),
  "a2aTask.cas": (s, p) => s.repos.a2a.casA2ATask(p),

  "a2aMessage.add": (s, p) => s.repos.a2a.addA2AMessage(p),
  "a2aMessage.get": (s, p) => s.repos.a2a.getA2AMessage(p),

  "flow.list": (s) => s.repos.flow.listFlows(),
  "flow.get": (s, p) => s.repos.flow.getFlow(p),
  "flow.create": (s, p) => s.repos.flow.createFlow(p),
  "flow.update": (s, p) => s.repos.flow.updateFlow(p),
  "flow.delete": (s, p) => s.repos.flow.deleteFlow(p),

  "flowRun.create": (s, p) => s.repos.flow.createFlowRun(p),
  "flowRun.finish": (s, p) => s.repos.flow.finishFlowRun(p),
  "flowRun.list": (s, p) => s.repos.flow.listFlowRuns(p),
  "flowRun.get": (s, p) => s.repos.flow.getFlowRun(p),

  "flowNodeRun.add": (s, p) => s.repos.flow.addFlowNodeRun(p),
  "flowNodeRun.list": (s, p) => s.repos.flow.listFlowNodeRuns(p),

  "control.audit.list": (s, p) => s.repos.control.listAudit(p),

  "turn.list": (s, p) => s.listTurns(p),
  "turn.get": (s, p) => s.getTurn(p),
  "turn.create": (s, p) => s.createTurn(p),
  "turn.update": (s, p) => s.updateTurn(p),
  "turn.delete": (s, p) => s.deleteTurn(p),

  "step.list": (s, p) => s.listSteps(p),
  "step.get": (s, p) => s.getStep(p),
  "step.create": (s, p) => s.createStep(p),
  "step.update": (s, p) => s.updateStep(p),
  "step.delete": (s, p) => s.deleteStep(p),

  "content.add": (s, p) => s.addContent(p),
  "content.get": (s, p) => s.getContent(p),

  "message.add": (s, p) => s.addMessage(p),
  "message.list": (s, p) => s.listMessages(p),
  "message.get": (s, p) => s.getMessage(p),
  "message.delete": (s, p) => s.deleteMessage(p),

  "call.add": (s, p) => s.addCall(p),
  "call.list": (s, p) => s.listCallsByReply(p),
  "call.get": (s, p) => s.getCall(p),
  "call.update": (s, p) => s.updateCall(p),
  "call.delete": (s, p) => s.deleteCall(p),

  "tool.list": (s) => s.repos.registry.listTools(),
  "tool.get": (s, p) => s.repos.registry.getTool(p),
  "tool.create": (s, p) => s.repos.registry.createTool(p),
  "tool.update": (s, p) => s.repos.registry.updateTool(p),
  "tool.delete": (s, p) => s.repos.registry.deleteTool(p),

  "skill.list": (s) => s.repos.registry.listSkills(),
  "skill.get": (s, p) => s.repos.registry.getSkill(p),
  "skill.create": (s, p) => s.repos.registry.createSkill(p),
  "skill.update": (s, p) => s.repos.registry.updateSkill(p),
  "skill.delete": (s, p) => s.repos.registry.deleteSkill(p),


  "toolSkill.link": (s, p) => s.repos.registry.linkToolSkill(p),
  "toolSkill.unlink": (s, p) => s.repos.registry.unlinkToolSkill(p),
  "toolSkill.listSkills": (s, p) => s.repos.registry.listSkillsForTool(p),
  "toolSkill.listTools": (s, p) => s.repos.registry.listToolsForSkill(p),

  "router.task.create": (s, p) => s.repos.router.createTask(p),
  "router.task.get": (s, p) => s.repos.router.getTask(p.taskId),
  "router.assignment.create": (s, p) => s.repos.router.createAssignment(p),
  "router.assignment.list": (s, p) => s.repos.router.listAssignments(p.taskId),
  "router.task.close": (s, p) => s.repos.router.closeTask(p),
  "router.report.settle": (s, p) => s.repos.router.settleReport(p),
  "router.task.list": (s) => s.repos.router.listTasks(),
  "router.report.review": (s, p) => s.repos.router.reviewReport(p),

};

export { OPS };
export default { OPS };
