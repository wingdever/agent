"use strict";

// Governance surface for the single interaction area. human and agent share
// one router role; router.tasks/task_dispatch/review operate on the one area, and
// set_holder hands the role over. No create/list: the area always exists.

const anyId = { oneOf: [{ type: "string" }, { type: "number" }] };

const sessionBind = {
  type: "object",
  properties: { session_id: anyId },
  required: ["session_id"],
  additionalProperties: false,
};

const holderSet = {
  type: "object",
  properties: {
    holder: { type: "string", enum: ["agent", "human"] },
    session_id: anyId,
  },
  required: ["holder"],
  additionalProperties: false,
};

const cwdDescriptor = {
  type: "object",
  properties: {
    path: { type: "string", minLength: 1 },
    machine: { type: "string", enum: ["host", "remote"] },
  },
  required: ["path", "machine"],
  additionalProperties: false,
};

const dispatch = {
  type: "object",
  properties: {
    description: { type: "string" },
    prompt: { type: "string" },
    cwd: cwdDescriptor,
    workspace_id: { type: "number" },
    instance: { type: "number" },
  },
  required: ["description", "prompt"],
  additionalProperties: false,
};

const continueTask = {
  type: "object",
  properties: {
    task_id: anyId,
    prompt: { type: "string" },
    description: { type: "string" },
  },
  required: ["task_id", "prompt"],
  additionalProperties: false,
};

const taskClose = {
  type: "object",
  properties: { task_id: anyId },
  required: ["task_id"],
  additionalProperties: false,
};

const review = {
  type: "object",
  properties: {
    report_id: anyId,
    reviewed_by: { type: "string" },
  },
  required: ["report_id"],
  additionalProperties: false,
};

const routerCancel = {
  type: "object",
  properties: { assignment_id: anyId },
  required: ["assignment_id"],
  additionalProperties: false,
};

const chatOpen = {
  type: "object",
  properties: {
    workspace_id: { type: "number" },
    instance: { type: "number" },
    cwd: cwdDescriptor,
  },
  required: ["workspace_id", "instance"],
  additionalProperties: false,
};

const instanceCreate = {
  type: "object",
  properties: {
    workspace_id: { type: "number" },
    workspace: { type: "string" },
  },
  required: ["workspace_id", "workspace"],
  additionalProperties: false,
};

const chatPrompt = {
  type: "object",
  properties: { session_id: { type: "string" }, text: { type: "string" } },
  required: ["session_id", "text"],
  additionalProperties: false,
};

const chatClose = {
  type: "object",
  properties: { session_id: { type: "string" } },
  required: ["session_id"],
  additionalProperties: false,
};

export default function defineRouterCommands(rpc) {
  rpc.define({
    name: "router.state",
    handler: async (core) => core.routerService.view(),
  });

  rpc.define({
    name: "router.bind_session",
    params: sessionBind,
    handler: async (core, params) => core.routerService.bindSession(params.session_id),
  });

  rpc.define({
    name: "router.set_holder",
    params: holderSet,
    handler: async (core, params) => {
      if (params.session_id != null) core.routerService.bindSession(params.session_id);
      return core.routerService.setHolder(params.holder);
    },
  });

  rpc.define({
    name: "router.workers",
    handler: async (core) => core.routerService.listWorkers(),
  });

  rpc.define({
    name: "router.tasks",
    handler: async (core) => core.routerService.tasksOf(),
  });

  rpc.define({
    name: "router.subscribe",
    streaming: true,
    handler: (core, value, { onEvent, onCancel }) => new Promise((resolve) => {
      let off = () => {};
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        off();
        resolve(null);
      };
      onCancel(finish);
      off = core.router.subscribe((frame) => {
        if (!done) onEvent(frame);
      });
      if (done) off();
    }),
  });

  rpc.define({
    name: "router.cancel",
    params: routerCancel,
    handler: async (core, params) => core.router.cancel(params.assignment_id),
  });

  rpc.define({
    name: "router.chat_open",
    params: chatOpen,
    handler: async (core, params) => core.router.chatOpen({
      workspace_id: params.workspace_id,
      instance: params.instance,
      cwd: params.cwd,
    }),
  });

  rpc.define({
    name: "router.chat_prompt",
    params: chatPrompt,
    handler: async (core, params) => core.router.chatPrompt(params.session_id, params.text),
  });

  rpc.define({
    name: "router.chat_close",
    params: chatClose,
    handler: async (core, params) => core.router.chatClose(params.session_id),
  });

  rpc.define({
    name: "router.task_continue",
    params: continueTask,
    handler: async (core, params) => core.routerService.continueTask(params.task_id, params.prompt, params.description),
  });

  rpc.define({
    name: "router.task_close",
    params: taskClose,
    handler: async (core, params) => core.routerService.closeTask(params.task_id),
  });

  rpc.define({
    name: "router.review",
    params: review,
    handler: async (core, params) => core.routerService.review(params.report_id, params.reviewed_by),
  });

  rpc.define({
    name: "router.task_dispatch",
    params: dispatch,
    handler: async (core, params, { onEvent = () => {} } = {}) => {
      const started = await core.router.dispatch({
        actor: "human",
        workspace_id: params.workspace_id,
        instance: params.instance,
        description: params.description,
        prompt: params.prompt,
        cwd: params.cwd,
        onEvent,
      });
      return {
        taskId: started.taskId,
        assignmentId: started.assignmentId,
        worker: started.worker,
      };
    },
  });

  rpc.define({
    name: "router.instance_create",
    params: instanceCreate,
    handler: async (core, params) => core.routerService.createInstance({
      workspace_id: params.workspace_id,
      workspace: params.workspace,
    }),
  });

  rpc.define({
    name: "router.bridge_start",
    handler: async (core) => core.router.bridgeStart(),
  });

  rpc.define({
    name: "router.bridge_stop",
    handler: async (core) => core.router.bridgeStop(),
  });
}
