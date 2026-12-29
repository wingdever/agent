"use strict";
// M0 重构：原 app.js 的 DOMContentLoaded 闭包已拆为多个独立 <script>（见 index.html）。
// 本文件仅作「装配器」：在 DOMContentLoaded 内：
//   1. 按 features.js 注册表补齐缺失的功能脚本并填 DOM 根引用
//   2. 按注册表顺序注册视图、调用 init* / boot 钩子
//   3. 定义跨域胶水函数 selectSession（会话切换：渲染消息 + 同步各指示器）
// 各域函数的实现见 modals.js / sidebar.js / chat-tab.js / web.js /
// translation-ui.js / composer.js / context-panel.js / compaction-ui.js / state.js。

document.addEventListener("DOMContentLoaded", function () {
  boot().catch(function (error) {
    console.error("[app] boot failed:", error);
  });
});

// Sidebar icons come from the generated window.AppIcons (assets/svg/*.svg).
// The emoji stays in the DOM as a fallback when a view has no icon file.
function applyNavIcons() {
  var icons = window.AppIcons;
  if (!icons) return;
  Array.prototype.forEach.call(document.querySelectorAll(".activity-bar [data-view]"), function (btn) {
    var svg = icons[btn.getAttribute("data-view")];
    var emoji = btn.querySelector(".nav-emoji");
    var label = btn.querySelector(".nav-label");
    if (!svg || !emoji || !label) return;
    var icon = document.createElement("span");
    icon.className = "nav-icon";
    icon.setAttribute("data-name", "nav-icon");
    icon.innerHTML = svg;
    btn.insertBefore(icon, label);
    btn.classList.add("has-svg-icon");
  });
}

// Self-drawn window title bar. Buttons are wired through the preload bridge;
// outside Electron they stay inert and the title bar is still visible.
function applyWindowControls() {
  var controls = window.windowControls;
  var host = document.querySelector(".window-controls");
  if (!controls || !host) return;
  var icons = window.AppIcons || {};
  var maxBtn = host.querySelector('[data-control="maximize"]');

  function paint(btn, name) {
    if (btn && icons[name]) btn.innerHTML = icons[name];
  }
  function syncMaximized() {
    controls.isMaximized().then(function (maximized) {
      maxBtn.title = maximized ? "还原" : "最大化";
      paint(maxBtn, maximized ? "win-restore" : "win-maximize");
    }).catch(function () {});
  }
  paint(host.querySelector('[data-control="minimize"]'), "win-minimize");
  paint(host.querySelector('[data-control="close"]'), "win-close");
  syncMaximized();

  host.addEventListener("click", function (event) {
    var btn = event.target.closest ? event.target.closest("[data-control]") : null;
    if (!btn) return;
    var action = btn.getAttribute("data-control");
    if (action === "minimize") controls.minimize();
    else if (action === "close") controls.close();
    else if (action === "maximize") controls.toggleMaximize().then(syncMaximized).catch(function () {});
  });
}

function loadScript(src) {
  return new Promise(function (resolve, reject) {
    if (document.querySelector('script[src="' + src + '"]')) { resolve(); return; }
    var script = document.createElement("script");
    script.src = src;
    script.async = false; // 保持注册表顺序
    script.onload = function () { resolve(); };
    script.onerror = function () { reject(new Error("UI feature script failed to load: " + src)); };
    document.body.appendChild(script);
  });
}

async function loadFeatureScripts(features) {
  for (var i = 0; i < features.views.length; i++) {
    var view = features.views[i];
    if (!view) continue;
    var scripts = view.scripts || (view.script ? [view.script] : []);
    for (var j = 0; j < scripts.length; j += 1) await loadScript(scripts[j]);
  }
}

async function boot() {
  var App = (window.App = window.App || {});
  applyNavIcons();
  applyWindowControls();

  // ---------- 1) 填充 DOM 根引用 ----------
  App.viewport = document.getElementById("viewport");
  App.sidebar = document.getElementById("sidebar");
  App.contextPanel = document.getElementById("contextPanel");
  App.chatTab = document.getElementById("chatTab");
  App.input = document.querySelector(".input-textarea");
  App.sendBtn = document.querySelector(".send-or-stop-btn");
  App.modelHttpStatus = document.querySelector(".model-http-status");
  App.sessionNameLabel = document.querySelector(".session-name");
  App.footerSessionStats = document.querySelector(".session-statistics");
  App.footerTokenUsage = document.querySelector(".token-usage");
  App.footerContextUsed = document.querySelector(".context-used");
  App.webTab = document.getElementById("webTab");
  App.chatScroller = App.chatTab ? App.chatTab.closest(".tab-body") : null;
  // 主视图容器与表头中随视图切换的两个槽位（modals.js App.showView）。
  App.mainView = document.getElementById("mainView");
  App.chatView = document.querySelector(".chat-view");
  App.viewTitleLabel = document.querySelector(".chat-header .view-title");
  App.viewDirtyBadge = document.querySelector(".chat-header .view-dirty-badge");
  App.viewHeaderSlot = document.querySelector(".chat-header .view-header-slot");
  App.sessionHeaderControls = document.querySelector(".chat-header .session-header-controls");

  // ---------- 2) 主视图注册（声明在 features.js，视图名 = index.html 左栏 data-view） ----------
  // 会话类页（聊天/轨迹）右槽用常驻的会话控制组，其余页的 header 由各域文件自注册时补上。
  var features = window.AppFeatures;
  if (!features || !Array.isArray(features.views) || !Array.isArray(features.init) || !Array.isArray(features.boot)) {
    throw new Error("UI feature registry missing: load features.js before app.js");
  }
  await loadFeatureScripts(features);
  features.views.forEach(function (view) {
    App.registerView(view.name, view);
  });

  // ---------- 3) 各域 init（DOMContentLoaded 内，DOM 已就绪） ----------
  features.init.forEach(function (name) {
    if (typeof App[name] !== "function") throw new Error("UI init missing: " + name);
    App[name]();
  });

  // ---------- 4) 跨域胶水：选择会话 ----------
  // 原闭包内 selectSession（行 2145）：切换 currentSessionId/currentActivity，
  // 重置轨迹缓存，渲染消息与各指示器，同步 plan-mode，清空状态栏。
  App.selectSession = async function selectSession(sess, node) {
    App.currentSessionId = sess.id;
    App.currentActivity = (sess && sess.activity) || "research";
    if (App.terminalPanel) App.terminalPanel.setSession(sess.id);
    if (App.resetWeb) App.resetWeb(); // 切换会话后轨迹需重新拉取
    if (App.sessionNameLabel) {
      var label = sess.name || ("会话 " + sess.id);
      App.sessionNameLabel.textContent = label;
      App.sessionNameLabel.title = label; // 表头截断后悬停显示全名
    }
    App.scheduleHeaderEval(); // 会话名变了（D2 可能撑大左组）→ 重新评估紧凑（D6）
    App.showView("chat");     // 点会话即回到聊天页（主视图由左栏切换，选会话是聊天页的动作）
    document.querySelectorAll(".session-item").forEach(function (n) { n.classList.remove("active"); });
    if (node) node.classList.add("active");
    var rendered = App.renderSessionMessages(sess.id);
    if (App.sessionSync) App.sessionSync.setSession(sess.id);
    App.currentActivityCompleted = false;
    App.renderActivityIndicator();
    App.renderSessionModeIndicator(); // currentSessionId 刚变化，同步模式指示器
    App.syncPlanModeFromActivity();
    App.resetStatusBar(); // 切换会话清空上一轮 token / 耗时统计
    if (App.input) App.input.focus();
    await rendered;
  };

  // ---------- 5) 启动渲染（声明在 features.js，按注册表顺序执行） ----------
  features.boot.forEach(function (name) {
    if (typeof App[name] !== "function") throw new Error("UI boot hook missing: " + name);
    App[name]();
  });
}
