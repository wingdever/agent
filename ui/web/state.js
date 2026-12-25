"use strict";
// M0 重构：app.js 拆分的状态与共享契约根。
//
// 原 app.js 是一个巨大的 DOMContentLoaded 闭包，内部数十个变量与函数互相耦合。
// 按「主闭包 + 域函数（最稳）」方案：保留 app.js 的 DOMContentLoaded 闭包作为
// 装配器，把各 // ---------- 区块抽成独立 <script> 文件，各文件向全局 window.App
// 挂载自己的函数。本文件定义 window.App 这个「伪闭包」：集中持有所有共享状态
// 变量与跨域通用工具，供各域文件与 app.js 装配器读写。
//
// 约定：
//   - 原闭包里的 `var x` 提升为 `App.xxx`（状态变量）
//   - 原闭包里的 `function f(){}` 提升为 `App.f = function(){}`（跨域可调用）
//   - 域文件内部如需调用其它域函数，一律走 `App.fn(...)` 或闭包内 `ctx.fn(...)`
//   - 纯逻辑不变，只改定义位置与访问前缀
//   - DOM 根引用由 app.js 在 DOMContentLoaded 内填入 App，本文件不在加载时获取 DOM

(function () {
  var App = (window.App = window.App || {});

  // ---------- DOM 根引用（DOMContentLoaded 内由 app.js 填充） ----------
  App.viewport = null;
  App.sidebar = null;
  App.contextPanel = null;
  App.chatTab = null;
  App.input = null;
  App.sendBtn = null;
  App.modelHttpStatus = null;
  App.sessionNameLabel = null;
  App.footerSessionStats = null;
  App.footerTokenUsage = null;
  App.footerContextUsed = null;
  App.webTab = null;
  App.chatScroller = null;

  // ---------- 会话 / 模式状态 ----------
  App.currentSessionId = null;
  App.currentActivity = "research";        // 当前会话活动（来自会话存储，可切换）
  App.selectedInitialActivity = "research"; // 新建会话初始活动
  App.bareHistory = [];                    // bare 模式的纯内存对话历史
  App.currentPlanMode = false;             // 由 activity=plan-mode 驱动

  // ---------- bare-chat 扁平渲染临时状态 ----------
  App.currentAssistantBubble = null;
  App.currentThoughtBubble = null;
  App.toolCards = {};

  // ---------- 自动翻译临时状态（中英对照，display-only） ----------
  App.flatUserWrap = null;
  App.flatUserBubble = null;
  App.flatUserOriginal = "";
  App.flatUserTranslation = null;
  App.flatAssistantTranslation = null;

  // ---------- turn-step 流式渲染 DOM 锚点 ----------
  App.liveTurn = null;
  App.liveStep = null;
  App.liveResponse = null;
  App.liveAnswer = null;
  App.liveCards = {};
  App.liveAgentRequest = null;
  App.liveUserInput = null;
  App.liveUserOriginal = "";
  App.liveUserTranslation = null;
  App.liveAssistantTranslation = null;

  // ---------- 状态栏聚合状态 ----------
  App.usageState = { prompt: null, completion: null, total: null, cached: null };
  App.turnStat = { steps: null, tools: null, durationMs: null };
  App.sessionStat = { turns: 0, steps: 0 };
  App.CONTEXT_WINDOW = 128000;

  // ---------- 活动指示器 / presence 自动机 ----------
  App.ACTIVITIES = ["plan-mode", "intent-recog", "goal-mode", "build-code", "discuss-doc", "research", "review-proj", "human-learn", "diagnose"];
  App.currentActivityCompleted = false;
  App.activityIndicatorEl = null;
  App.headerDensity = 0; // 0 key:value / 1 value-only / 2 svg icon
  App.IDLE_TIMEOUT_MS = 10 * 60 * 1000;
  App.PRESENCE_TICK_MS = 30 * 1000;
  App.lastUserActivity = Date.now();
  App.presenceAuto = true;

  // ---------- 上下文占用环形图 ----------
  App.CIRC_R = 5.5;
  App.CIRC_C = 2 * Math.PI * 5.5;
  App.ctxDonutFill = null;
  App.ctxDonutLabel = null;

  // ---------- 压缩状态 ----------
  App.compactionHappenedInTurn = false;

  // ---------- composer：引用 / 推理控件 ----------
  // 读写特性不再在前端写死：权限预设直接读 tools.list 返回的 mode（registry 里的 read/write/both）。
  App.pendingRefs = [];
  App.reasoningControl = "think-switch";
  App.modelSelector = null;
  App.effortSelector = null;
  App.ARTIFACT_TOOLS = { write: 1, edit: 1 };
  App.HTTP_STATUS_LABEL = { "on-wait": "wait", "on-post": "post", "on-get": "get" };

  // ---------- 头部紧凑评估调度器（initHeaderCompact 内赋值真实实现） ----------
  App.scheduleHeaderEval = function () {};

  // ---------- 通用工具函数（原闭包内助手，跨域共用） ----------

  // 替代原生 prompt/confirm/alert（Electron 环境不支持）
  App.showModal = function showModal(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var overlay = document.createElement("div");
      overlay.className = "modal-overlay";
      overlay.setAttribute("data-name", "modal-overlay");
      var box = document.createElement("div");
      box.className = "modal-box";
      box.setAttribute("data-name", "modal-box");
      var title = document.createElement("div");
      title.className = "modal-title";
      title.textContent = opts.title || "";
      box.appendChild(title);
      var input = null;
      var errEl = null;
      if (opts.kind === "alert" || opts.kind === "confirm") {
        var msg = document.createElement("div");
        msg.className = "modal-message";
        msg.textContent = opts.message || "";
        box.appendChild(msg);
      } else if (opts.kind === "select") {
        input = document.createElement("select");
        input.className = "modal-input";
        (opts.options || []).forEach(function (option) {
          var node = document.createElement("option");
          node.value = option.value;
          node.textContent = option.label;
          input.appendChild(node);
        });
        input.value = opts.defaultValue || "";
        box.appendChild(input);
      } else {
        input = document.createElement("input");
        input.className = "modal-input";
        input.type = "text";
        input.placeholder = opts.placeholder || "";
        input.value = opts.defaultValue || "";
        box.appendChild(input);
        errEl = document.createElement("div");
        errEl.className = "modal-error";
        errEl.hidden = true;
        box.appendChild(errEl);
      }
      var btnRow = document.createElement("div");
      btnRow.className = "modal-buttons";
      // alert 只是告知，不提供取消（否则「取消」关掉弹窗等于「确定」，语义重复）。
      var cancelBtn = null;
      if (opts.kind !== "alert") {
        cancelBtn = document.createElement("button");
        cancelBtn.className = "modal-cancel";
        cancelBtn.textContent = opts.cancelText || "取消";
        btnRow.appendChild(cancelBtn);
      }
      var okBtn = document.createElement("button");
      okBtn.className = "modal-ok";
      okBtn.textContent = opts.okText || "确定";
      btnRow.appendChild(okBtn);
      box.appendChild(btnRow);
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      var done = false;
      function close(val) {
        if (done) return;
        done = true;
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        resolve(val);
      }
      function submit() {
        if (opts.kind === "alert") { close(); return; }
        if (opts.kind === "confirm") { close(true); return; }
        if (opts.kind === "select") { close(input.value); return; }
        var v = input.value.trim();
        if (!v) {
          errEl.textContent = opts.emptyError || "请输入内容";
          errEl.hidden = false;
          input.focus();
          return;
        }
        close(v);
      }
      if (cancelBtn) cancelBtn.addEventListener("click", function () { close(opts.kind === "confirm" ? false : null); });
      okBtn.addEventListener("click", submit);
      overlay.addEventListener("click", function (e) { if (e.target === overlay) close(opts.kind === "confirm" ? false : null); });
      if (input) {
        input.addEventListener("keydown", function (e) {
          if (e.key === "Enter") { e.preventDefault(); submit(); }
          else if (e.key === "Escape") { e.preventDefault(); close(opts.kind === "confirm" ? false : null); }
        });
        // HTMLSelectElement has no select(); only text inputs/textarea do.
        setTimeout(function () { input.focus(); if (typeof input.select === "function") input.select(); }, 0);
      } else {
        setTimeout(function () { okBtn.focus(); }, 0);
      }
    });
  };
  // 轻量提示条：右上角滑入，自动消失。用于不该打断流程但又必须让用户看到的反馈
  // （操作失败、删除后的可撤销提示等）。kind: info | warn | error
  App.toast = function toast(message, opts) {
    opts = opts || {};
    var host = document.getElementById("toastHost");
    if (!host) {
      host = document.createElement("div");
      host.id = "toastHost";
      host.className = "toast-host";
      host.setAttribute("data-name", "toast-host");
      document.body.appendChild(host);
    }
    var item = document.createElement("div");
    item.className = "toast toast-" + (opts.kind || "info");
    item.setAttribute("data-name", "toast");
    item.textContent = String(message == null ? "" : message);
    host.appendChild(item);
    var ttl = typeof opts.duration === "number" ? opts.duration : 4000;
    // 点击即可关闭；超时自动淡出
    var alive = true;
    function dismiss() {
      if (!alive) return;
      alive = false;
      item.classList.add("toast-leaving");
      setTimeout(function () { if (item.parentNode) item.parentNode.removeChild(item); }, 180);
    }
    item.addEventListener("click", dismiss);
    if (ttl > 0) setTimeout(dismiss, ttl);
    return item;
  };
  // 操作失败统一提示：附上后端给的 reason，避免只进 console 用户看不见。
  App.reportError = function reportError(purpose, error) {
    var reason = error && (error.message || error) || "未知错误";
    App.toast(purpose + "：" + reason, { kind: "error", duration: 6000 });
  };

  App.uiPrompt = function uiPrompt(title, defaultValue, extra) {
    return App.showModal(Object.assign({ kind: "prompt", title: title, defaultValue: defaultValue || "" }, extra || {}));
  };
  App.uiConfirm = function uiConfirm(message) {
    return App.showModal({ kind: "confirm", title: "请确认", message: message, okText: "确定", cancelText: "取消" });
  };
  App.uiAlert = function uiAlert(message) {
    return App.showModal({ kind: "alert", title: "提示", message: message, okText: "确定" });
  };
  App.uiSelect = function uiSelect(title, options, defaultValue) {
    return App.showModal({ kind: "select", title: title, options: options || [], defaultValue: defaultValue || "" });
  };

  // 会话创建时选中的智能预设：仅前端按 sessionId 记忆。系统提示在会话首轮
  // 装配后缓存，所以预设不提供会话中途切换。
  var SESSION_AGENTS_KEY = "agent.sessionAgents";
  App.sessionAgents = (function () {
    try { return JSON.parse(localStorage.getItem(SESSION_AGENTS_KEY)) || {}; } catch (e) { return {}; }
  })();
  App.setSessionAgent = function setSessionAgent(sessionId, id, name) {
    if (sessionId == null) return;
    App.sessionAgents[String(sessionId)] = id ? { id: id, name: name || id } : null;
    try { localStorage.setItem(SESSION_AGENTS_KEY, JSON.stringify(App.sessionAgents)); } catch (e) { /* storage disabled */ }
    if (App.renderSessionModeIndicator) App.renderSessionModeIndicator();
  };
  App.getSessionAgent = function getSessionAgent(sessionId) {
    if (sessionId == null) return null;
    var value = App.sessionAgents[String(sessionId)];
    return value && value.id ? value : null;
  };
  // 暴露给 settings.js 等后续模块复用（替代原生 prompt/confirm/alert）。
  window.uiPrompt = App.uiPrompt;
  window.uiConfirm = App.uiConfirm;
  window.uiAlert = App.uiAlert;

  // 行内「⋯」菜单：主操作留在行上，次要操作（改名/删除）收进菜单。
  // 菜单单例：同一时刻只允许一个打开，点空白处或再次点按钮即关闭。
  var openRowMenuEl = null;
  function closeRowMenu() {
    if (openRowMenuEl && openRowMenuEl.parentNode) openRowMenuEl.parentNode.removeChild(openRowMenuEl);
    openRowMenuEl = null;
    document.removeEventListener("click", onDocClickRowMenu, true);
  }
  function onDocClickRowMenu(ev) {
    if (openRowMenuEl && !openRowMenuEl.contains(ev.target)) closeRowMenu();
  }
  // items: [{ label, onClick, danger? }] —— 返回 ⋯ 按钮，调用方挂进行节点。
  App.buildRowMenu = function buildRowMenu(items) {
    var btn = document.createElement("button");
    btn.className = "row-menu-btn";
    btn.setAttribute("data-name", "row-menu-btn");
    btn.title = "更多操作";
    btn.textContent = "⋯";
    btn.addEventListener("click", function (ev) {
      ev.stopPropagation(); // 不触发行点击（选中）
      if (openRowMenuEl) { closeRowMenu(); return; }
      var menu = document.createElement("div");
      menu.className = "row-menu";
      menu.setAttribute("data-name", "row-menu");
      items.forEach(function (item) {
        var b = document.createElement("button");
        b.className = "row-menu-item" + (item.danger ? " danger" : "");
        b.textContent = item.label;
        b.addEventListener("click", function (e) {
          e.stopPropagation();
          closeRowMenu();
          item.onClick();
        });
        menu.appendChild(b);
      });
      btn.parentNode.appendChild(menu);
      openRowMenuEl = menu;
      document.addEventListener("click", onDocClickRowMenu, true);
    });
    return btn;
  };

  // 创建带 data-name 的 div
  App.makeEl = function makeEl(name, cls) {
    var n = document.createElement("div");
    n.setAttribute("data-name", name);
    if (cls) n.className = cls;
    return n;
  };
  App.safeParse = function safeParse(s) {
    try { return JSON.parse(s); } catch (e) { return {}; }
  };
  App.scrollChatToBottom = function scrollChatToBottom() {
    if (App.chatScroller) App.chatScroller.scrollTop = App.chatScroller.scrollHeight;
  };

  // 字节数人类可读（renderToolResult 的 read 结果概要用到）。
  // 注：原 app.js 调用了 formatBytes 但从未定义，此处补全。
  App.formatBytes = function formatBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
    return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
  };

  // value → 图标集中映射；未收录的 value 回退到该项通用图标。
  var SESSION_ICON_MAP = {
    sessionModeIndicator: { "bare-chat": "mode-bare", "bare": "mode-bare", "turn-step": "mode-turn-step", "step": "mode-turn-step" },
    sessionAgentIndicator: { "主智能": "preset-main", "主档": "preset-main", "main": "preset-main", "qq-bot": "preset-qq-bot", "rag-curator": "preset-rag-curator", "翻译智能": "preset-translator", "translator": "preset-translator" },
    activityIndicator: {
      "plan-mode": "activity-plan-mode", "intent-recog": "activity-intent-recog", "goal-mode": "activity-goal-mode",
      "build-code": "activity-build-code", "discuss-doc": "activity-discuss-doc", "research": "activity-research",
      "review-proj": "activity-review-proj", "human-learn": "activity-human-learn", "diagnose": "activity-diagnose",
      "coding": "activity-coding",
    },
    presenceSwitch: { "in": "presence-in", "out": "presence-out" },
    autonomySwitch: { "supervised": "autonomy-supervised", "super": "autonomy-supervised", "autonomous": "autonomy-autonomous", "auto": "autonomy-autonomous" },
  };
  var SESSION_ICON_FALLBACK = {
    sessionModeIndicator: "ctrl-mode", sessionAgentIndicator: "ctrl-preset", activityIndicator: "ctrl-activity",
    presenceSwitch: "ctrl-presence", autonomySwitch: "ctrl-autonomy",
  };
  function sessionIconFor(el, value) {
    var raw = String(value || "").trim().split(/\s+/)[0];
    var map = SESSION_ICON_MAP[el.id] || {};
    var name = map[raw] || map[raw.toLowerCase()] || SESSION_ICON_FALLBACK[el.id];
    return name && window.AppIcons ? (window.AppIcons[name] || "") : "";
  }

  // 三档标签：0 key:value / 1 仅 value / 2 SVG 图标；title 始终保留完整标签。
  App.applyLabel = function applyLabel(el) {
    if (!el) return;
    var d = el.dataset;
    var full = d.labelFull;
    var short = d.labelShort;
    if (full == null || short == null) return;
    el.title = full;
    var density = App.headerDensity || 0;
    if (density === 0) { el.textContent = full; return; }
    if (density === 1) { el.textContent = short; return; }
    var colon = String(full).indexOf(":");
    var value = d.labelValue || (colon >= 0 ? String(full).slice(colon + 1) : full);
    var svg = sessionIconFor(el, value);
    if (svg) el.innerHTML = svg;
    else el.textContent = short;
  };
  App.setLabels = function setLabels(el, full, short) {
    if (!el) return;
    el.dataset.labelFull = full;
    el.dataset.labelShort = short;
    var colon = String(full).indexOf(":");
    el.dataset.labelValue = String(colon >= 0 ? String(full).slice(colon + 1) : full).trim().split(/\s+/)[0];
    App.applyLabel(el);
    App.scheduleHeaderEval();
  };
  App.applyDensity = function applyDensity(level) {
    level = Math.max(0, Math.min(2, Number(level) || 0));
    if (level === App.headerDensity) return;
    App.headerDensity = level;
    var header = document.querySelector(".chat-header");
    if (header) {
      header.setAttribute("data-density", String(level));
      if (level >= 1) header.setAttribute("data-compact", "1");
      else header.removeAttribute("data-compact");
    }
    ["sessionModeIndicator", "sessionAgentIndicator", "activityIndicator", "presenceSwitch", "autonomySwitch"]
      .forEach(function (id) { App.applyLabel(document.getElementById(id)); });
  };
  App.applyCompact = function applyCompact(compact) {
    App.applyDensity(compact ? 1 : 0);
  };

  // 状态栏渲染与重置（原 app.js 行 1727–1802，抽为跨域共享，因活动/权限/自主度变化都会触发）
  App.fmtNum = function fmtNum(n) { return (n == null) ? "-" : String(n); };
  App.fmtPct = function fmtPct(num, den) {
    if (num == null || den == null || !den) return "-";
    return Math.round((num / den) * 100) + "%";
  };
  App.fmtTok = function fmtTok(n) {
    if (n == null) return "-";
    if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
    return String(n);
  };
  App.ensureContextDonut = function ensureContextDonut() {
    if (!App.footerContextUsed || App.ctxDonutFill) return;
    App.footerContextUsed.innerHTML = "";
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 14 14");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("ctx-donut");
    var track = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    track.setAttribute("class", "ctx-donut-track");
    track.setAttribute("cx", "7"); track.setAttribute("cy", "7"); track.setAttribute("r", String(App.CIRC_R));
    App.ctxDonutFill = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    App.ctxDonutFill.setAttribute("class", "ctx-donut-fill");
    App.ctxDonutFill.setAttribute("cx", "7"); App.ctxDonutFill.setAttribute("cy", "7"); App.ctxDonutFill.setAttribute("r", String(App.CIRC_R));
    App.ctxDonutFill.setAttribute("transform", "rotate(-90 7 7)");
    App.ctxDonutFill.setAttribute("stroke-dasharray", "0 " + App.CIRC_C);
    svg.appendChild(track);
    svg.appendChild(App.ctxDonutFill);
    App.ctxDonutLabel = document.createElement("span");
    App.ctxDonutLabel.className = "ctx-donut-label";
    App.footerContextUsed.appendChild(svg);
    App.footerContextUsed.appendChild(App.ctxDonutLabel);
  };
  App.setContextDonut = function setContextDonut(pct) {
    App.ensureContextDonut();
    if (!App.ctxDonutFill) return;
    var clamped = Math.max(0, Math.min(100, pct == null ? 0 : pct));
    var arc = (clamped / 100) * App.CIRC_C;
    App.ctxDonutFill.setAttribute("stroke-dasharray", arc.toFixed(3) + " " + (App.CIRC_C - arc).toFixed(3));
    if (App.ctxDonutLabel) App.ctxDonutLabel.textContent = (pct == null) ? "-" : Math.round(pct) + "%";
  };
  App.renderStatusBar = function renderStatusBar() {
    if (App.footerSessionStats) {
      var tps = "-";
      if (App.usageState.total != null && App.turnStat.durationMs != null && App.turnStat.durationMs > 0) {
        tps = (App.usageState.total / (App.turnStat.durationMs / 1000)).toFixed(0);
      }
      App.footerSessionStats.textContent =
        "⟳ " + App.fmtNum(App.sessionStat.turns) + " turns " + App.fmtNum(App.sessionStat.steps) + " steps · " + tps + " tok/s";
    }
    if (App.footerTokenUsage) {
      App.footerTokenUsage.textContent =
        "▤ " + App.fmtTok(App.usageState.total) + " tok · Cache hit " + App.fmtPct(App.usageState.cached, App.usageState.prompt);
    }
    var ctxPct = (App.usageState.total != null) ? (App.usageState.total / App.CONTEXT_WINDOW) * 100 : null;
    App.setContextDonut(ctxPct);
  };
  App.resetStatusBar = function resetStatusBar() {
    App.usageState = { prompt: null, completion: null, total: null, cached: null };
    App.turnStat = { steps: null, tools: null, durationMs: null };
    App.sessionStat = { turns: 0, steps: 0 };
    App.renderStatusBar();
  };
})();
