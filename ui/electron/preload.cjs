"use strict";
// Bridge for the renderer: window controls are always available (self-drawn
// title bar); the IPC transport bridge is only exposed in IPC mode so HTTP
// mode keeps using fetch in api.js.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("windowControls", {
  minimize() { return ipcRenderer.invoke("window:minimize"); },
  toggleMaximize() { return ipcRenderer.invoke("window:toggleMaximize"); },
  isMaximized() { return ipcRenderer.invoke("window:isMaximized"); },
  close() { return ipcRenderer.invoke("window:close"); },
});

const transportArg = process.argv.find((arg) => arg.startsWith("--agent-transport="));
const transport = transportArg
  ? transportArg.slice("--agent-transport=".length)
  : (process.env.AGENT_TRANSPORT || "http");

// HTTP mode: the per-launch UI token the transport requires from pages.
const uiTokenArg = process.argv.find((arg) => arg.startsWith("--agent-ui-token="));
const uiToken = uiTokenArg ? uiTokenArg.slice("--agent-ui-token=".length) : "";
if (transport !== "ipc" && uiToken) {
  contextBridge.exposeInMainWorld("agentHttpAuth", { token: uiToken });
}

if (transport === "ipc") {
  const UI_ID = Math.random().toString(36).slice(2) + "-" + process.pid;
  contextBridge.exposeInMainWorld("agentBridge", {
    // 原生文件夹选择对话框（主进程处理），返回所选目录绝对路径或 null
    selectFolder() {
      return ipcRenderer.invoke("agent:selectFolder");
    },
    cancel(callId) {
      return ipcRenderer.send("agent:cancel", callId);
    },
    call(fn, params, onEvent) {
      const callId = Math.random().toString(36).slice(2);
      const listener = (_e, evt) => {
        if (evt && evt.callId === callId && onEvent) onEvent(evt);
      };
      ipcRenderer.on("agent:event", listener);
      const promise = ipcRenderer
        .invoke("agent:call", { fn: fn, params: params || {}, callId: callId, uiId: UI_ID })
        .finally(() => ipcRenderer.removeListener("agent:event", listener));
      promise.callId = callId;
      return promise;
    },
    listFunctions() {
      return ipcRenderer.invoke("agent:call", { fn: "tools.list", params: {}, callId: "x" });
    },
  });
}
