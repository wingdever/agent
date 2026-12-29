"use strict";

// UI-facing storage commands. Only the subset the renderer actually uses is
// exposed; the rest of Store.run stays internal.

import { resolveWorkspaceFolder } from "./../../context/index.js";

const anyId = { oneOf: [{ type: "string" }, { type: "number" }] };
const payload = {
  type: "object",
  properties: { payload: { type: "object" } },
  required: ["payload"],
  additionalProperties: false,
};
const noParams = { type: "object", properties: {}, additionalProperties: false };
const bySession = {
  type: "object",
  properties: { session_id: anyId },
  required: ["session_id"],
  additionalProperties: false,
};

export default function defineStorageCommands(rpc) {
  const read = (name, storeOp, params) => {
    rpc.define({
      name,
      params,
      handler: (core, value) => core.store.run(storeOp, value),
    });
  };
  const write = (name, storeOp, params = payload) => {
    rpc.define({
      name,
      params,
      handler: (core, value) => core.store.run(storeOp, value.payload),
    });
  };
  const writeSession = (name, storeOp, params = payload) => {
    rpc.define({
      name,
      params,
      handler: async (core, value) => {
        // agent's remote/UI surface is soft-delete only; `hard` is a
        // mobile-agent-local extension and must never delete a session tree here.
        const input = storeOp === "session.delete"
          ? { id: value.payload && value.payload.id }
          : value.payload;
        const row = await core.store.run(storeOp, input);
        core.sessionEvents.publishSessionRow(row);
        return row;
      },
    });
  };

  read("session.list", "session.list", {
    type: "object",
    properties: {
      workspace_id: anyId,
      includeDeleted: { type: "boolean" },
    },
    additionalProperties: false,
  });
  // A session belongs to a workspace: say so in the schema (invalid_params)
  // instead of letting the NOT NULL column fail inside the store.
  writeSession("session.create", "session.create", {
    type: "object",
    properties: {
      payload: { type: "object", properties: { workspace_id: anyId }, required: ["workspace_id"] },
    },
    required: ["payload"],
    additionalProperties: false,
  });
  writeSession("session.update", "session.update");
  writeSession("session.delete", "session.delete");
  writeSession("session.restore", "session.restore");
  rpc.define({
    name: "session.subscribe",
    params: {
      type: "object",
      properties: {
        workspace_id: anyId,
        session_id: anyId,
      },
      additionalProperties: false,
    },
    streaming: true,
    handler: (core, value, { onEvent, onCancel, uiId }) => new Promise((resolve) => {
      let done = false;
      let snapshotSent = false;
      const buffered = [];
      const emit = (event) => {
        if (done) return;
        if (!snapshotSent) buffered.push(event);
        else onEvent(event);
      };
      let off = () => {};
      const finish = () => {
        if (done) return;
        done = true;
        off();
        resolve(null);
      };
      onCancel(finish);

      // Start the trajectory read and capture the watermark in the same turn;
      // the subscriber sees every event after the watermark, and the snapshot
      // is always the first frame on the stream.
      const trajectoryPromise = value.session_id != null
        ? core.store.run("session.trajectory", { session_id: value.session_id })
        : Promise.resolve(null);
      const baseline = core.sessionEvents.nextSeq();
      off = core.sessionEvents.subscribe({
        uiId: uiId || null,
        workspaceId: value.workspace_id,
        sessionId: value.session_id,
        watermark: baseline,
        send: emit,
      });
      if (done) off();

      Promise.resolve(trajectoryPromise).then((trajectory) => {
        if (done) return;
        if (value.session_id != null) onEvent({ type: "sync-snapshot", seq: baseline, trajectory });
        snapshotSent = true;
        for (const event of buffered) onEvent(event);
        buffered.length = 0;
      }, finish);
    }),
  });
  read("session.compactions", "session.compactions", bySession);
  read("session.trajectory", "session.trajectory", bySession);
  read("session.tail", "session.tail", bySession);
  rpc.define({
    name: "session.discard",
    params: {
      type: "object",
      properties: { session_id: anyId },
      required: ["session_id"],
      additionalProperties: false,
    },
    handler: async (core, value) => {
      const row = await core.store.run("session.discard", value);
      core.sessionEvents.publishSessionRow(row);
      return row;
    },
  });
  rpc.define({
    name: "session.branch",
    params: {
      type: "object",
      properties: {
        session_id: anyId,
        from_message_id: anyId,
      },
      required: ["session_id", "from_message_id"],
      additionalProperties: false,
    },
    handler: async (core, value) => {
      const row = await core.store.run("session.branch", value);
      core.sessionEvents.publishSessionRow(row);
      return row;
    },
  });

  // workspaces.folder_path 存的是用户给的原始值（可能是 "Downloads" 这类相对路径），
  // UI 需要能显示完整位置，因此在返回行上附加计算字段 absolute_path（不落库）：
  // 能解析到真实目录就用解析结果，解析不到就给出基于 cwd 的绝对形式。
  const withAbsolutePath = (row) => {
    if (!row || typeof row.folder_path !== "string" || !row.folder_path.trim()) return row;
    const resolved = resolveWorkspaceFolder(row.folder_path);
    const absolute = resolved || (row.folder_path.startsWith("/") ? row.folder_path : null);
    return absolute ? Object.assign({}, row, { absolute_path: absolute }) : row;
  };
  rpc.define({
    name: "workspace.list",
    params: noParams,
    handler: async (core) => {
      const rows = (await core.store.run("workspace.list", {})) || [];
      return rows.map(withAbsolutePath);
    },
  });
  write("workspace.create", "workspace.create");
  write("workspace.delete", "workspace.delete");

  read("turn.list", "turn.list", bySession);
  read("step.list", "step.list", {
    type: "object",
    properties: { turn_id: anyId },
    required: ["turn_id"],
    additionalProperties: false,
  });
  read("message.list", "message.list", {
    type: "object",
    properties: { step_id: anyId, session_id: anyId },
    required: ["step_id"],
    additionalProperties: false,
  });
  read("call.list", "call.list", {
    type: "object",
    properties: { reply_id: anyId },
    required: ["reply_id"],
    additionalProperties: false,
  });
};
