"use strict";
// settings-modal：运行时设置弹窗（流式开关 + provider + 模型）。
// 持久化到 user/settings.json：通过后端 settings op 读写，前端不依赖 localStorage。
// 依赖 window.AgentClient（api.js）与 window.uiConfirm/uiAlert（app.js）。
(function () {
  function ready(fn) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn);
    else fn();
  }

  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    attrs = attrs || {};
    for (var k in attrs) {
      if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
      var v = attrs[k];
      if (v == null) continue;
      if (k === "className") e.className = v;
      else if (k === "dataset") { for (var d in v) e.setAttribute("data-" + d, v[d]); }
      else if (k === "onclick") e.addEventListener("click", v);
      else if (k === "value") e.value = v;
      else e.setAttribute(k, v);
    }
    if (children != null) {
      if (!Array.isArray(children)) children = [children];
      children.forEach(function (c) {
        if (c == null) return;
        e.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
      });
    }
    return e;
  }

  var overlay = null, streamSwitchEl = null, autoCompactSwitchEl = null, reasoningControlSel = null, appearanceSel = null;
  var state = { stream: false, reasoningControl: "think-switch", autoCompact: true };
  var AGENT_FIELDS = ["identity", "persona", "instructions", "provider", "model", "effort", "toolsMode", "tools"];
  var providers = [];

  function getSettings() { return state; }
  window.getSettings = getSettings;

  // 外观：跟随系统 / 浅色 / 深色，持久化在 localStorage（与 mobile-agent 同源），
  // 默认跟随系统，通过 document.documentElement 的 data-theme 驱动 CSS 变量。
  function applyAppearance(setting) {
    var dark = setting === "dark" || (setting === "system" && window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    try { localStorage.setItem("theme", setting); } catch (e) { /* storage disabled */ }
  }
  window.App.applyAppearance = applyAppearance;

  async function loadSettings() {
    try {
      var st = await window.AgentClient.call("config.get", {});
      state = Object.assign({ stream: false, reasoningControl: "think-switch", autoCompact: true }, st || {});
    } catch (e) { /* 后端未就绪时用默认 */ }
    AGENT_FIELDS.forEach(function (key) { delete state[key]; });
  }

  async function loadProviders() {
    try { providers = await window.AgentClient.call("config.providers.get", {}); }
    catch (e) { providers = []; }
    if (!Array.isArray(providers)) providers = [];
  }

  function save() {
    var payload = Object.assign({}, state);
    AGENT_FIELDS.forEach(function (key) { delete payload[key]; });
    window.AgentClient.call("config.set", { payload: payload }).catch(function () {});
  }

  function renderStreamSwitch() {
    var on = !!state.stream;
    streamSwitchEl.textContent = on ? "流式输出：开" : "流式输出：关";
    streamSwitchEl.classList.toggle("active", on);
  }

  // 自动压缩开关（settings.autoCompact，默认开）。关掉后只剩手动 /compact。
  function renderAutoCompactSwitch() {
    var on = state.autoCompact !== false;
    autoCompactSwitchEl.textContent = on ? "自动压缩：开" : "自动压缩：关";
    autoCompactSwitchEl.classList.toggle("active", on);
  }

  function populateProviders() {
    if (!providerSelEl) return;
    providerSelEl.innerHTML = "";
    providers.forEach(function (p) {
      providerSelEl.appendChild(el("option", { value: p.name }, p.name));
    });
    if (state.provider && providers.some(function (p) { return p.name === state.provider; })) {
      providerSelEl.value = state.provider;
    } else if (providers.length) {
      state.provider = providers[0].name;
      providerSelEl.value = state.provider;
    }
  }

  function allModelsGrouped() {
    var groups = [];
    providers.forEach(function (p) {
      // 仅纳入启用（enabled===true）的模型
      var ms = (p.models || []).filter(function (m) { return m && m.enabled === true; }).map(function (m) { return m.name || m; });
      if (ms.length) groups.push({ provider: p.name, models: ms });
    });
    return groups;
  }

  // 按 provider 用 optgroup 分组渲染全部模型（跨 provider 可选），并记录每个模型归属的 provider
  function populateModels() {
    modelSelEl.innerHTML = "";
    var groups = allModelsGrouped();
    groups.forEach(function (g) {
      var grp = el("optgroup", { label: g.provider });
      g.models.forEach(function (m) {
        var o = el("option", { value: m }, m);
        o.setAttribute("data-provider", g.provider);
        grp.appendChild(o);
      });
      modelSelEl.appendChild(grp);
    });
    if (state.model) {
      var hit = null;
      groups.forEach(function (g) { if (g.models.indexOf(state.model) !== -1) hit = g.provider; });
      if (hit) {
        modelSelEl.value = state.model;
        // 当前模型归属的 provider 与设置里的 provider 不一致时，按模型对齐
        if (state.provider !== hit) { state.provider = hit; if (providerSelEl) providerSelEl.value = hit; }
        return;
      }
    }
    // 无有效模型时，回退到当前 provider 的首个模型
    if (groups.length) {
      var first = groups[0];
      state.provider = first.provider;
      state.model = first.models[0];
      if (providerSelEl) providerSelEl.value = first.provider;
      modelSelEl.value = first.models[0];
    }
  }

  function buildShell() {
    streamSwitchEl = el("button", {
      className: "stream-switch", dataset: { name: "stream-switch" },
      onclick: function () { state.stream = !state.stream; renderStreamSwitch(); save(); },
    });
    renderStreamSwitch();

    autoCompactSwitchEl = el("button", {
      className: "stream-switch", dataset: { name: "auto-compact-switch" },
      onclick: function () {
        state.autoCompact = state.autoCompact === false;
        renderAutoCompactSwitch();
        save();
      },
    });
    renderAutoCompactSwitch();

    // 推理参数控件：决定 composer 中渲染 think-switch 还是 effort-selector（二者语义冲突，只能二选一）。
    reasoningControlSel = el("select", {
      className: "settings-reasoning-control-select", dataset: { name: "reasoning-control-selector" },
    }, [
      el("option", { value: "effort-selector" }, "推理等级 (effort-selector)"),
      el("option", { value: "think-switch" }, "思考开关 (think-switch)"),
    ]);
    reasoningControlSel.addEventListener("change", function () {
      state.reasoningControl = reasoningControlSel.value;
      save();
      // 通知 composer 重新按设置渲染推理控件
      window.dispatchEvent(new CustomEvent("reasoning-control-changed", { detail: state.reasoningControl }));
    });

    appearanceSel = el("select", {
      className: "settings-appearance-select", dataset: { name: "appearance-selector" },
    }, [
      el("option", { value: "system" }, "跟随系统"),
      el("option", { value: "light" }, "浅色"),
      el("option", { value: "dark" }, "深色"),
    ]);
    appearanceSel.addEventListener("change", function () { applyAppearance(appearanceSel.value); });

    var card = el("div", { className: "settings-card" }, [
      el("h3", null, "设置"),
      el("div", { className: "settings-row" }, [el("span", null, "外观"), appearanceSel]),
      el("div", { className: "settings-row" }, [el("span", null, "流式输出"), streamSwitchEl]),
      el("div", { className: "settings-row" }, [el("span", null, "自动压缩"), autoCompactSwitchEl]),
      el("div", { className: "settings-note" },
        "开启后：每次模型请求前按上下文窗口（80%）检查压力，先裁剪超长工具结果，仍超限则把较老历史压成一份 checkpoint；" +
        "原始消息保留在存储里，聊天区仍展示全部历史。关闭后只剩手动 /compact。"),
      el("div", { className: "settings-note" },
        "Provider、模型、身份与人格在「🧠 智能」页的主智能中配置。"),
      el("div", { className: "settings-row" }, [el("span", null, "推理参数控件"), reasoningControlSel]),
      el("div", { className: "settings-note" },
        "思考开关与推理等级都向模型注入推理参数，二者冲突，只能显示一个。" +
        "选择“推理等级”则在 composer 显示分级下拉（none/low/high…）；选择“思考开关”则显示开/关按钮。"),
      el("div", { className: "settings-actions" }, [
        el("button", { className: "close-settings-btn", dataset: { name: "close-settings-btn" }, onclick: closeSettings }, "关闭"),
      ]),
    ]);

    overlay = el("div", { className: "settings-modal", dataset: { name: "settings-page" } }, [card]);
    overlay.addEventListener("click", function (e) { if (e.target === overlay) closeSettings(); });
    window.App.mountViewPage(overlay, "settings");
    // 模型配置（增删 provider / model）变更后，重新同步下拉列表
    window.addEventListener("providers-changed", function () {
      if (overlay && !overlay.hidden) {
        loadProviders();
      }
    });
  }

  async function openSettings() {
    if (!overlay) buildShell();
    overlay.hidden = false;
    await loadSettings();
    await loadProviders();
    renderStreamSwitch();
    renderAutoCompactSwitch();
    if (reasoningControlSel) {
      reasoningControlSel.value = state.reasoningControl || "think-switch";
    }
    if (appearanceSel) {
      try { appearanceSel.value = localStorage.getItem("theme") || "system"; }
      catch (e) { appearanceSel.value = "system"; }
    }
  }
  function closeSettings() {
    if (overlay) overlay.hidden = true;
    window.App.showView("chat");
  }

  function modeSelect(dataName) {
    var wrap = document.querySelector("." + dataName);
    return wrap ? wrap.querySelector("select") : null;
  }
  function initModeSelect(dataName, storageKey, fallback) {
    var sel = modeSelect(dataName);
    if (!sel) return;
    var saved = localStorage.getItem(storageKey);
    sel.value = saved || fallback;
    sel.addEventListener("change", function () { localStorage.setItem(storageKey, sel.value); });
  }
  // 按钮开关：恢复持久化值并渲染（data-mode + 文字 + active 高亮）
  function initModeSwitch(btnId, storageKey, fallback, label) {
    var btn = document.getElementById(btnId);
    if (!btn) return;
    var v = localStorage.getItem(storageKey) || fallback;
    btn.setAttribute("data-mode", v);
    btn.textContent = label + ": " + v;
    btn.classList.toggle("active", v === "out" || v === "autonomous");
  }
  function initComposerMode() {
    // autonomy：supervised/autonomous，用户显式提权/降权，跨会话保留
    initModeSwitch("autonomySwitch", "agent.autonomy", "supervised", "自主");
    // presence：运行时自动态（idle 检测/插话），默认 in，不持久化
    var pBtn = document.getElementById("presenceSwitch");
    if (pBtn) { pBtn.setAttribute("data-mode", "in"); pBtn.textContent = "在场: in"; pBtn.classList.remove("active"); }
  }

  ready(function () {
    var saved = "system";
    try { saved = localStorage.getItem("theme") || "system"; } catch (e) {}
    applyAppearance(saved);
    if (window.matchMedia) {
      var media = window.matchMedia("(prefers-color-scheme: dark)");
      var onChange = function () {
        var current = "system";
        try { current = localStorage.getItem("theme") || "system"; } catch (e) {}
        if (current === "system") applyAppearance("system");
      };
      if (media.addEventListener) media.addEventListener("change", onChange);
      else if (media.addListener) media.addListener(onChange);
    }
    initComposerMode();
    loadSettings().catch(function () {});
    var btn = document.getElementById("settingsBtn");
    if (btn) btn.addEventListener("click", openSettings);
  });
})();
