"use strict";

// 主项目协调器：
//   1. 按 AGENT_UI 选择并启动对应的 UI 子项目（默认 electron）
//   2. 由主项目统一拉起 transport 层（共享），各 UI 子项目只负责创建窗口
//
// Channels run as independent services. This process only consumes their
// HTTP/SSE surface: it never builds a driver or opens a platform connection.
import path from "path";
import { randomBytes } from "crypto";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { app, BrowserWindow } from "electron";
import { createCore } from "./core/index.js";
import { createProxies } from "./proxies/registry.js";
import { createSessionBinder } from "./lib/channel-consumer/sessions.js";
import { createConnectionManager } from "./lib/channel-consumer/connections.js";
import { attach as attachChannelListen } from "./core/loops/builtins/channel-listen/run.js";
import { attachAll as attachA2AListeners, stopAllA2AListeners } from "./core/a2a/listen.js";
import { stopAllListeners } from "./lib/channel-listen/index.js";
import {
  discoverConsumerTargets, discoverHistoryTargets, serviceRepoRoot,
} from "./lib/channel-service/mode.js";
import { createChannelHistoryManager } from "./lib/channel-history/manager.js";
import { PROJECT_ROOT } from "./lib/paths/index.js";
import { startTransport, startRemoteTransport } from "./core/transport.js";
import { readSettings } from "./core/config/index.js";
import { readKbServiceConfig, startKbService } from "./core/flow/kb-service.js";

const AGENT_UI = process.env.AGENT_UI || "electron";
const TRANSPORT = process.env.AGENT_TRANSPORT || "http";
const LOOP_ENGINE = "node-graph";
// Secret for the app's own window. Pages from any website can reach loopback,
// so the HTTP transport admits browser callers only with a token; without a
// configured AGENT_API_TOKEN a fresh one is minted per launch and handed to
// the window through preload (never via env, so child processes don't see it).
const UI_TOKEN = process.env.AGENT_API_TOKEN || randomBytes(32).toString("hex");
// Consumer-side state (sessions, dedupe, read-only history) lives in the
// channel-service repo data root, beside the service's own runtime files.
const DATA_ROOT = process.env.CHANNEL_SERVICE_DATA_DIR
  ? path.resolve(process.env.CHANNEL_SERVICE_DATA_DIR)
  : serviceRepoRoot();

// Keep Chromium state (localStorage, caches) with the portable app data.
app.setPath("userData", path.join(PROJECT_ROOT, "data", "electron"));

const a2aListeners = [];

// UI 子项目注册表：将来新增 UI（如 web）在此登记即可，无需改协调逻辑。
const UIS = {
  electron: "./ui/electron/main.js",
  // web: "./ui/web/main.js",
};

if (!Object.prototype.hasOwnProperty.call(UIS, AGENT_UI)) {
  console.error(`[launcher] 未知 AGENT_UI='${AGENT_UI}'，可选：${Object.keys(UIS).join(", ")}`);
  process.exit(1);
}

// UI 子项目按环境变量动态选定，ESM 下用动态 import 加载（其 main.js 导出 { start, createWindow }）
async function loadUI(name) {
  const ns = await import(UIS[name]);
  return ns.default && typeof ns.default.createWindow === "function" ? ns.default : ns;
}

let server = null;
let core = null;
let ui = null;
let kbService = null;

function ensureProjectCwdAndUserConfig() {
  // Packaged builds are portable: keep relative data/ paths beside the app
  // and seed editable config skeletons on first launch.
  if (app.isPackaged) process.chdir(PROJECT_ROOT);
  const userDir = path.join(PROJECT_ROOT, "user");
  for (const name of ["providers.json", "kb-service.json"]) {
    const target = path.join(userDir, name);
    if (!existsSync(target)) {
      mkdirSync(userDir, { recursive: true });
      copyFileSync(path.join(PROJECT_ROOT, "assets", "user", name), target);
    }
  }
}

app.whenReady()
  .then(async () => {
    ensureProjectCwdAndUserConfig();
    console.log(`[launcher] 启动 transport 层 (${TRANSPORT}) …`);
    const proxies = await createProxies();
    console.log(`[launcher] proxies=${proxies.length}`);
    core = await createCore({ proxies, channels: null });
    core.channelServices = new Map();
    const historyTargets = discoverHistoryTargets({ dataRoot: DATA_ROOT });
    const historyManager = createChannelHistoryManager({ targets: historyTargets });
    core.channelHistoryManager = historyManager;

    const sessions = createSessionBinder({
      store: core.store,
      file: path.join(DATA_ROOT, "channels", "sessions.json"),
      workspaceFolder: PROJECT_ROOT,
    });

    // A channel is only connected when its service answers /health as running.
    // Unreachable services are recorded as unavailable — no listener, no retry.
    // The channel page's "reconnect" button re-probes on user request.
    const connections = createConnectionManager({
      core,
      targets: discoverConsumerTargets(),
      sessions,
      dataRoot: DATA_ROOT,
      historyManager,
      attach: attachChannelListen,
      log: (line) => console.log(line),
    });
    core.channelConnections = connections;
    await connections.start();

    // A2A is a protocol edge like a channel, not a second core.
    try {
      a2aListeners.push(...attachA2AListeners(core, { log: (line) => console.log(line) }));
    } catch (error) {
      console.error("[launcher] a2a attach failed:", (error && error.message) || error);
    }
    // A paused turn only survives a restart through its snapshot
    // (docs/runtime/turn-pause.md §4): restore before any client can open a
    // session, so the first look at that session already shows it paused.
    try {
      const restored = await core.snapshots.restoreAll(core.agent);
      if (restored.length) console.log(`[launcher] restored paused session(s): ${restored.join(", ")}`);
    } catch (e) {
      console.error("[launcher] pause restore failed:", (e && e.message) || e);
    }
    server = await startTransport(TRANSPORT, core, { uiToken: UI_TOKEN });
    // Remote access over the network (agent-specs docs/v2/remote/auth.md):
    // off by default; a failure here must not stop the local app.
    // The listener is owned by core.remote so the UI can turn it on and off.
    const remoteSettings = readSettings().remote || {};
    const remotePort = process.env.AGENT_REMOTE_PORT || remoteSettings.port;
    core.remote.setListener(() => startRemoteTransport(core, {
      port: remotePort === undefined ? undefined : Number(remotePort),
      host: remoteSettings.host,
    }));
    if (remoteSettings.enabled === true || process.env.AGENT_REMOTE_PORT) {
      try {
        await core.remote.startListener();
      } catch (e) {
        console.error("[launcher] remote access failed to start:", (e && e.message) || e);
      }
    }
    // Dedicated kb-answer HTTP service (user/kb-service.json is its config truth).
    // A broken or missing config must not stop the main app.
    try {
      const kbConfig = readKbServiceConfig();
      if (kbConfig.enabled) {
        kbService = await startKbService({ core, config: kbConfig });
        console.log(`[launcher] kb-service listening on http://${kbConfig.host}:${kbService.port}`);
      }
    } catch (e) {
      console.error("[launcher] kb-service failed to start:", (e && e.message) || e);
    }
    ui = await loadUI(AGENT_UI);
    return server;
  })
  .then((s) => {
    server = s || null;
    console.log(`[launcher] transport=${TRANSPORT} ready, ui=${AGENT_UI}, loopEngine=${LOOP_ENGINE}`);
    ui.createWindow({ uiToken: UI_TOKEN });
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) ui.createWindow({ uiToken: UI_TOKEN });
    });
  })
  .catch((e) => {
    console.error("[launcher] 启动失败:", e.message);
    app.quit();
  });

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", async () => {
  // Paused sessions are snapshotted before anything else is torn down, and
  // before the store closes (docs/runtime/turn-pause.md §4.2).
  if (core && core.snapshots && core.agent) {
    try {
      const written = await core.snapshots.writeAll(core.agent.registry.list());
      if (written.length) console.log(`[launcher] wrote pause snapshot(s): ${written.join(", ")}`);
    } catch (e) {
      console.error("[launcher] pause snapshot failed:", (e && e.message) || e);
    }
  }
  if (core && core.channelConnections) core.channelConnections.stopAll();
  if (core && core.channelHistoryManager) core.channelHistoryManager.closeAll();
  stopAllA2AListeners();
  stopAllListeners();
  if (server && server.close) server.close();
  if (kbService && typeof kbService.close === "function") {
    try {
      await kbService.close();
    } catch (e) {
      console.error("[launcher] kb-service close failed:", (e && e.message) || e);
    }
  }
  if (core && core.remote) core.remote.stopListener().catch(() => {});
  // Core owns service cleanup in reverse construction order. The launcher only
  // stops inbound listeners, writes snapshots, and closes the transport.
  if (core && typeof core.dispose === "function") {
    try {
      await core.dispose();
    } catch (e) {
      console.error("[launcher] core dispose failed:", (e && e.message) || e);
    }
  }
});
