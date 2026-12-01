"use strict";

// Governance surface for the single interaction area. human and agent share
// one router role; page.tasks/dispatch/review operate on the one area, and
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
    worker_id: { type: "string" },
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

const pageCancel = {
  type: "object",
  properties: { assignment_id: anyId },
  required: ["assignment_id"],
  additionalProperties: false,
};

const chatOpen = {
  type: "object",
  properties: { worker_id: { type: "string" }, cwd: cwdDescriptor },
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

export default function definePageCommands(rpc) {
  rpc.define({
    name: "page.state",
    handler: async (core) => core.pages.view(),
  });

  rpc.define({
    name: "page.bind_session",
    params: sessionBind,
    handler: async (core, params) => core.pages.bindSession(params.session_id),
  });

  rpc.define({
    name: "page.set_holder",
    params: holderSet,
    handler: async (core, params) => {
      if (params.session_id != null) core.pages.bindSession(params.session_id);
      return core.pages.setHolder(params.holder);
    },
  });

  rpc.define({
    name: "page.workers",
    handler: async (core) => core.pages.listWorkers(),
  });

  rpc.define({
    name: "page.tasks",
    handler: async (core) => core.pages.tasksOf(),
  });

  rpc.define({
    name: "page.subscribe",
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
    name: "page.cancel",
    params: pageCancel,
    handler: async (core, params) => core.router.cancel(params.assignment_id),
  });

  rpc.define({
    name: "page.chat_open",
    params: chatOpen,
    handler: async (core, params) => core.router.chatOpen({ workerId: params.worker_id, cwd: params.cwd }),
  });

  rpc.define({
    name: "page.chat_prompt",
    params: chatPrompt,
    handler: async (core, params) => core.router.chatPrompt(params.session_id, params.text),
  });

  rpc.define({
    name: "page.chat_close",
    params: chatClose,
    handler: async (core, params) => core.router.chatClose(params.session_id),
  });

  rpc.define({
    name: "page.continue",
    params: continueTask,
    handler: async (core, params) => core.pages.continueTask(params.task_id, params.prompt, params.description),
  });

  rpc.define({
    name: "page.task_close",
    params: taskClose,
    handler: async (core, params) => core.pages.closeTask(params.task_id),
  });

  rpc.define({
    name: "page.review",
    params: review,
    handler: async (core, params) => core.pages.review(params.report_id, params.reviewed_by),
  });

  rpc.define({
    name: "page.dispatch",
    params: dispatch,
    handler: async (core, params, { onEvent = () => {} } = {}) => {
      const started = await core.router.dispatch({
        actor: "human",
        workerId: params.worker_id,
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
}
