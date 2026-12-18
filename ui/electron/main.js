"use strict";
import { app, BrowserWindow, ipcMain, dialog, shell } from "electron";
import path from "path";
import { fileURLToPath as __fileURLToPath } from "node:url";
import { dirname as __pathDirname } from "node:path";
const __dirname = __pathDirname(__fileURLToPath(import.meta.url));

const TRANSPORT = process.env.AGENT_TRANSPORT || "http";

// Native folder picker for the renderer (via preload's agentBridge).
let _selectFolderRegistered = false;
function registerSelectFolder() {
  if (_selectFolderRegistered) return;
  _selectFolderRegistered = true;
  ipcMain.handle("agent:selectFolder", async () => {
    const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
    if (result.canceled || !result.filePaths || !result.filePaths.length) return null;
    return result.filePaths[0];
  });
}
registerSelectFolder();

// Window controls for the self-drawn title bar (no native frame).
ipcMain.handle("window:minimize", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) win.minimize();
});
ipcMain.handle("window:toggleMaximize", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return false;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
});
ipcMain.handle("window:isMaximized", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return Boolean(win && win.isMaximized());
});
ipcMain.handle("window:close", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win) win.close();
});

// Linux display compatibility: explicit ozone-wayland under Wayland.
if (process.env.WAYLAND_DISPLAY && !process.env.AGENT_OZONE) {
  app.commandLine.appendSwitch("ozone-platform", "wayland");
} else if (process.env.AGENT_OZONE) {
  app.commandLine.appendSwitch("ozone-platform", process.env.AGENT_OZONE);
}

function createWindow(options = {}) {
  const uiToken = String(options.uiToken || "");
  const win = new BrowserWindow({
    width: 900,
    height: 680,
    show: false,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      additionalArguments: [`--agent-transport=${TRANSPORT}`, `--agent-ui-token=${uiToken}`],
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  win.loadFile(path.join(__dirname, "..", "web", "index.html"));
  win.once("ready-to-show", () => { win.show(); win.focus(); });
  win.on("did-finish-load", () => console.log("[main] 页面加载完成"));
  win.on("did-fail-load", (_e, code, desc) => console.error("[main] 页面加载失败:", code, desc));
  console.log("[main] window created -> ui/web/index.html");
  return win;
}

export default { createWindow };
