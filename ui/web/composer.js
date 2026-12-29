"use strict";
// M0 重构：原 app.js 闭包内「composer：发送 / 模型与推理选择器 / @引用 / 推理开关 / 表头紧凑」区块。
// 抽为独立 <script>，向 window.App 挂载。原闭包内 var 提升为 App.xxx，跨域调用走 App.fn(...)。
// DOM 根（input/sendBtn/modelSelector/effortSelector 等）由 app.js 装配器填入 App，init 阶段取用。

(function () {
  var App = (window.App = window.App || {});

  // ---------- 设置读写（与 settings.js 同源） ----------
  function getSettings() {
    try { return window.AgentClient.call("config.get", {}); } catch (e) { return Promise.resolve({}); }
  }
  function saveSettings(patch) {
    try { return window.AgentClient.call("config.set", { payload: patch }); } catch (e) { return Promise.resolve({}); }
  }
  // Model/effort live in the main agent profile; read-modify-write so the
  // other profile fields survive a change from the footer selectors.
  function saveMain(patch) {
    return window.AgentClient.call("agent.get", {}).then(function (current) {
      var next = Object.assign({}, current || {}, patch);
      delete next.id;
      return window.AgentClient.call("agent.upsert", { payload: next });
    });
  }
  App.getSettings = getSettings;
  App.saveSettings = saveSettings;

  // ---------- 智能预设选择（新建会话时调用） ----------
  App.openAgentPicker = function openAgentPicker(callback, defaultId) {
    var agents = [];
    window.AgentClient.call("agent.list", {}).then(function (list) {
      agents = (list && list.agents) || [];
      var options = [{ value: "", label: "主智能（默认）" }];
      agents.forEach(function (agent) {
        options.push({ value: agent.id, label: agent.name || agent.id });
      });
      return App.uiSelect("选择智能预设", options, defaultId || "");
    }).then(function (id) {
      var chosen = null;
      for (var i = 0; i < agents.length; i += 1) {
        if (agents[i].id === id) { chosen = agents[i]; break; }
      }
      callback(id ? { id: id, name: (chosen && chosen.name) || id } : null);
    }).catch(function (err) {
      App.reportError("加载智能预设失败", err);
      callback(null);
    });
  };

  // ---------- 权限预设映射（grill Q2） ----------
  //  read-only        : mode=read 的工具 allow，mode=write / both 的 deny
  //  workspace-write  : mode=read / both 的工具 allow，mode=write 的 deny（写路径由 fs-policy 限制）
  //  full-access      : 全部 allow（default=allow，不逐个列）
  //  fine-grained     : 不改写，打开侧栏 permissions modal 沿用 user/* 配置
  // 读写特性来自 registry 的 mode 字段（tools.list），前端不再维护工具名白名单。
  App.applyPermissionPreset = function applyPermissionPreset(preset) {
    if (preset === "fine-grained") {
      var pBtn = document.getElementById("permissionsBtn");
      if (pBtn) pBtn.click();
      return;
    }
    window.AgentClient.call("tools.list", {}).then(function (list) {
      var tools = {};
      (list || []).forEach(function (t) {
        var mode = t.mode || "write";
        if (preset === "read-only") tools[t.name] = mode === "read" ? "allow" : "deny";
        else if (preset === "workspace-write") tools[t.name] = mode === "write" ? "deny" : "allow";
        else tools[t.name] = "allow"; // full-access
      });
      return window.AgentClient.call("config.permissions.upsert", {
        payload: { default: (preset === "full-access") ? "allow" : "deny", tools: tools },
      });
    }).catch(function (e) { console.error("applyPermissionPreset failed:", e); });
  };

  App.initPermissionSelector = function initPermissionSelector() {
    var permissionSelector = document.getElementById("permissionSelector");
    if (permissionSelector) {
      permissionSelector.addEventListener("change", function () { App.applyPermissionPreset(permissionSelector.value); });
    }
  };

  // ---------- 模型选择器 ----------
  App.initModelSelector = function initModelSelector() {
    App.modelSelector = document.getElementById("modelSelector");
    function refreshModelSelector() {
      if (!App.modelSelector) return;
      window.AgentClient.call("config.providers.get", {}).then(function (list) {
        var models = [];
        App.modelSelector.innerHTML = "";
        (list || []).forEach(function (p) {
          if (!p.models || !p.models.length) return;
          var grp = document.createElement("optgroup");
          grp.label = p.name;
          p.models.forEach(function (m) {
            if (m.enabled !== true) return;
            models.push(m.name);
            var o = document.createElement("option");
            o.value = m.name; o.textContent = m.name;
            o.setAttribute("data-provider", p.name);
            grp.appendChild(o);
          });
          App.modelSelector.appendChild(grp);
        });
        getSettings().then(function (st) {
          if (st && st.model && models.indexOf(st.model) >= 0) {
            App.modelSelector.value = st.model;
            refreshEffortLevels(st.model);
          }
        });
      }).catch(function () {});
    }
    function refreshEffortLevels(modelName) {
      if (!App.effortSelector) return;
      var opt = App.modelSelector ? App.modelSelector.querySelector('option[value="' + (modelName || "").replace(/"/g, '\\"') + '"]') : null;
      var provider = opt ? opt.getAttribute("data-provider") : null;
      getSettings().then(function (st) {
        var savedEffort = st && st.effort;
        return window.AgentClient.call("models.capabilities", { provider: provider, model: modelName }).then(function (res) {
          var levels = (res && res.effort && res.effort.length) ? res.effort.slice() : ["low", "medium", "high"];
          if (levels.indexOf("none") < 0) levels.unshift("none");
          App.effortSelector.innerHTML = "";
          levels.forEach(function (lv) {
            var o = document.createElement("option");
            o.value = lv; o.textContent = lv;
            App.effortSelector.appendChild(o);
          });
          var initial;
          if (savedEffort && levels.indexOf(savedEffort) >= 0) {
            initial = savedEffort;
          } else if (res && res.default_level && levels.indexOf(res.default_level) >= 0) {
            initial = res.default_level;
          } else {
            initial = levels[0];
          }
          App.effortSelector.value = initial;
          saveMain({ effort: App.effortSelector.value });
        });
      }).catch(function () {});
    }
    App.refreshEffortLevels = refreshEffortLevels;

    if (App.modelSelector) {
      App.modelSelector.addEventListener("change", function () {
        var opt = App.modelSelector.querySelector('option[value="' + (App.modelSelector.value || "").replace(/"/g, '\\"') + '"]');
        var provider = opt ? opt.getAttribute("data-provider") : null;
        var patch = { model: App.modelSelector.value };
        if (provider) patch.provider = provider;
        saveMain(patch);
        refreshEffortLevels(App.modelSelector.value);
        if (App.refreshContextWindow) App.refreshContextWindow();
      });
      refreshModelSelector();
      if (App.refreshContextWindow) App.refreshContextWindow();
      window.addEventListener("providers-changed", function () { refreshModelSelector(); });
    }
  };

  // ---------- 推理等级选择器 ----------
  App.initEffortSelector = function initEffortSelector() {
    App.effortSelector = document.getElementById("effortSelector");
    if (App.effortSelector) {
      App.effortSelector.addEventListener("change", function () { saveMain({ effort: App.effortSelector.value }); });
    }
  };

  // think-switch 与 effort-selector 语义冲突，由设置 reasoningControl 决定渲染哪一个。
  function isThinkOn() {
    var ts = document.getElementById("thinkSwitch");
    return !!(ts && ts.classList.contains("active"));
  }
  function applyReasoningControlVisibility() {
    var ts = document.getElementById("thinkSwitch");
    if (ts) ts.style.display = (App.reasoningControl === "think-switch") ? "" : "none";
    var effortWrap = document.querySelector(".model-effort-selector");
    if (App.effortSelector) App.effortSelector.style.display = (App.reasoningControl === "effort-selector") ? "" : "none";
    if (effortWrap) effortWrap.style.display = (App.reasoningControl === "effort-selector" || App.reasoningControl === "think-switch") ? "" : "none";
  }
  function loadReasoningControl() {
    return getSettings().then(function (st) {
      App.reasoningControl = (st && st.reasoningControl) || "think-switch";
      applyReasoningControlVisibility();
    }).catch(function () {});
  }
  App.computeEffort = function computeEffort() {
    if (App.reasoningControl === "think-switch") {
      return isThinkOn() ? undefined : "none";
    }
    if (App.effortSelector) return App.effortSelector.value || undefined;
    return undefined;
  };
  App.initReasoningControl = function initReasoningControl() {
    loadReasoningControl();
    window.addEventListener("reasoning-control-changed", function (e) {
      App.reasoningControl = e.detail || "think-switch";
      applyReasoningControlVisibility();
    });
  };

  // ---------- @ 引用：文件 / 会话 ----------
  App.initRefs = function initRefs() {
    var refBtn = document.getElementById("refBtn");
    var refChips = document.querySelector(".ref-chips");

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

    App.renderRefChips = function renderRefChips() {
      if (!refChips) return;
      refChips.innerHTML = "";
      if (!App.pendingRefs.length) { refChips.hidden = true; return; }
      refChips.hidden = false;
      App.pendingRefs.forEach(function (ref, idx) {
        var chip = document.createElement("span");
        chip.className = "ref-chip ref-" + ref.type;
        chip.setAttribute("data-name", "ref-chip");
        chip.textContent = (ref.type === "file" ? "📄 " : ref.type === "skill" ? "📖 " : "💬 ") + ref.label;
        var x = document.createElement("button");
        x.className = "ref-chip-remove";
        x.setAttribute("data-name", "ref-chip-remove");
        x.textContent = "×";
        x.addEventListener("click", function () {
          App.pendingRefs.splice(idx, 1);
          App.renderRefChips();
        });
        chip.appendChild(x);
        refChips.appendChild(chip);
      });
    };

    function openRefMenu() {
      var overlay = document.createElement("div");
      overlay.className = "modal-overlay";
      overlay.setAttribute("data-name", "ref-menu-overlay");
      var box = document.createElement("div");
      box.className = "modal-box ref-menu";
      box.setAttribute("data-name", "ref-menu");
      var title = document.createElement("div");
      title.className = "modal-title";
      title.textContent = "引用为上下文";
      box.appendChild(title);

      var sessionItem = document.createElement("button");
      sessionItem.className = "ref-menu-item";
      sessionItem.textContent = "💬 引用历史会话…";
      sessionItem.addEventListener("click", function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        pickSessionRef();
      });
      box.appendChild(sessionItem);

      var fileItem = document.createElement("button");
      fileItem.className = "ref-menu-item";
      fileItem.textContent = "📄 引用本地文件…";
      fileItem.addEventListener("click", function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        pickFileRef();
      });
      box.appendChild(fileItem);

      var skillItem = document.createElement("button");
      skillItem.className = "ref-menu-item";
      skillItem.textContent = "📖 引用技能…";
      skillItem.addEventListener("click", function () {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        openSkillRefSelector();
      });
      box.appendChild(skillItem);

      overlay.appendChild(box);
      overlay.addEventListener("click", function (e) { if (e.target === overlay) overlay.parentNode.removeChild(overlay); });
      document.body.appendChild(overlay);
    }

    async function pickSessionRef() {
      try {
        var list = await window.AgentClient.call("session.list", { includeDeleted: true });
        if (!list || !list.length) { await App.uiAlert("没有可引用的会话"); return; }
        var options = list.map(function (s) { return (s.name || ("会话 " + s.id)) + (s.deleted_at ? " (已删)" : ""); }).join("\n");
        var pick = await App.uiPrompt("输入要引用的会话序号（0 取消）:\n" + options.split("\n").map(function (n, i) { return (i + 1) + ". " + n; }).join("\n"), "1");
        var i = parseInt(pick, 10);
        if (!i || i < 1 || i > list.length) return;
        var s = list[i - 1];
        App.pendingRefs.push({ type: "session", id: s.id, name: s.name || ("会话 " + s.id), label: s.name || ("会话 " + s.id) });
        App.renderRefChips();
      } catch (e) { console.error("pick session ref failed:", e); }
    }

    async function pickFileRef() {
      var p = await App.uiPrompt("输入要引用的本地文件路径", "");
      if (!p) return;
      App.pendingRefs.push({ type: "file", path: p, label: p.split("/").pop() || p });
      App.renderRefChips();
    }

    // @菜单的技能引用块：skills.list 已按 isUserInvocable 过滤，故选择器只出现
    // 用户可调用技能；选中后推 {type:"skill", name} 引用 chip，随 chat 的
    // references 参数发出（后端 resolveReferences 渲染为 <skill_content> 块）。
    // 选择器 UI 对应 docs/ui/ui.md 的 skill-ref-selector（skill-search-input + skill-list）。
    async function openSkillRefSelector() {
      var list;
      try {
        list = await window.AgentClient.call("skills.list", {});
      } catch (e) {
        console.error("load skills failed:", e);
        list = [];
      }
      if (!list || !list.length) { await App.uiAlert("没有可引用的技能"); return; }

      var overlay = document.createElement("div");
      overlay.className = "modal-overlay";
      overlay.setAttribute("data-name", "skill-ref-selector-overlay");
      var box = document.createElement("div");
      box.className = "modal-box skill-ref-selector";
      box.setAttribute("data-name", "skill-ref-selector");
      var title = document.createElement("div");
      title.className = "modal-title";
      title.textContent = "引用技能";
      box.appendChild(title);

      var search = document.createElement("input");
      search.className = "skill-search-input";
      search.setAttribute("data-name", "skill-search-input");
      search.type = "text";
      search.placeholder = "过滤技能名 / 描述…";
      box.appendChild(search);

      var listEl = document.createElement("div");
      listEl.className = "skill-list";
      listEl.setAttribute("data-name", "skill-list");
      box.appendChild(listEl);

      function render(filter) {
        filter = (filter || "").trim().toLowerCase();
        listEl.innerHTML = "";
        var shown = list.filter(function (s) {
          if (!filter) return true;
          return (s.name + " " + (s.description || "")).toLowerCase().indexOf(filter) !== -1;
        });
        if (!shown.length) {
          listEl.appendChild(el("div", { className: "empty-hint" }, filter ? "无匹配技能" : "没有可引用的技能"));
          return;
        }
        shown.forEach(function (s) {
          var name = el("div", { className: "skill-element-name" }, s.name);
          var desc = el("div", { className: "skill-element-desc" }, s.description || "");
          var item = el("div", {
            className: "skill-element",
            dataset: { name: "skill-element", skill: s.name },
            onclick: function () {
              if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
              App.pendingRefs.push({ type: "skill", name: s.name, label: "@" + s.name });
              App.renderRefChips();
            },
          }, [name, desc]);
          listEl.appendChild(item);
        });
      }
      render("");

      search.addEventListener("input", function () { render(search.value); });
      overlay.appendChild(box);
      overlay.addEventListener("click", function (e) { if (e.target === overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay); });
      document.body.appendChild(overlay);
      search.focus();
    }

    if (refBtn) refBtn.addEventListener("click", openRefMenu);
    if (App.input) {
      App.input.addEventListener("input", function () {
        if (App.input.value.slice(-1) === "@" && window.getSelection && getSelection().isCollapsed) {
          openRefMenu();
        }
      });
    }
  };

  // ---------- think / search 开关 ----------
  App.initSwitches = function initSwitches() {
    var thinkSwitch = document.getElementById("thinkSwitch");
    var searchSwitch = document.getElementById("searchSwitch");
    if (thinkSwitch) thinkSwitch.addEventListener("click", function () { thinkSwitch.classList.toggle("active"); });
    loadReasoningControl();
    if (searchSwitch) searchSwitch.addEventListener("click", function () { searchSwitch.classList.toggle("active"); });
  };

  // ---------- bare-chat 发送 ----------
  App.runBareChat = async function runBareChat(text) {
    App.input.value = "";
    var userNode = App.appendFlatUser(text);
    App.flatUserWrap = userNode.wrap;
    App.flatUserBubble = userNode.bubble;
    App.flatUserOriginal = text;
    App.flatUserTranslation = null;
    App.flatAssistantTranslation = null;
    App.bareHistory.push({ role: "user", content: text });
    App.currentAssistantBubble = null; App.toolCards = {};
    try {
      await window.AgentClient.call("chat.send", { mode: "bare", messages: App.bareHistory.slice(), references: App.pendingRefs.slice(), effort: App.computeEffort(), model: (App.modelSelector && App.modelSelector.value ? App.modelSelector.value : undefined) }, App.onChatEvent);
      App.pendingRefs = []; App.renderRefChips();
    } catch (e) {
      console.error("chat failed:", e);
      App.appendMessage("assistant", "[出错] " + (e && e.message ? e.message : e));
    }
  };

  // ---------- 主发送 ----------
  // 会话默认名为「新会话」时，首条消息自动成为会话名（最多 40 字，与 mobile-agent 一致）。
  App.autoNameSession = function autoNameSession(sessionId, text) {
    if (!sessionId || !text) return;
    var label = App.sessionNameLabel && App.sessionNameLabel.textContent;
    if (label && label !== "新会话") return;
    var name = String(text).replace(/\s+/g, " ").trim().slice(0, 40);
    if (!name) return;
    window.AgentClient.call("session.update", { payload: { id: sessionId, name: name } })
      .then(function (row) {
        var finalName = (row && row.name) || name;
        if (App.sessionNameLabel && String(App.currentSessionId) === String(sessionId)) {
          App.sessionNameLabel.textContent = finalName;
          App.sessionNameLabel.title = finalName;
          App.scheduleHeaderEval();
        }
      })
      .catch(function () {});
  };

  App.beginLiveTurn = function beginLiveTurn(text) {
    App.hideEmptyHint();
    App.resetLive();
    App.liveTurn = App.makeEl("turn", "turn");
    App.chatTab.appendChild(App.liveTurn);
    App.liveStep = App.makeEl("step", "step");
    App.liveTurn.appendChild(App.liveStep);
    App.liveResponse = App.makeEl("model-response", "model-response");
    App.liveStep.appendChild(App.liveResponse);
    App.liveAnswer = null; App.liveCards = {};
    if (text !== undefined) App.addAgentRequest(text);
  };

  App.onSend = async function onSend() {
    var text = App.input.value.trim();
    if (!text) return;
    App.markUserActivity();
    if (text.charAt(0) === "/") { await App.runSlashCommand(text); return; }
    if (App.isBare()) { await App.runBareChat(text); return; }
    if (!App.currentSessionId) { await App.uiAlert("请先在左侧选择或新建一个会话"); return; }
    App.input.value = "";
    App.autoNameSession(App.currentSessionId, text);
    App.beginLiveTurn(text);
    try {
      var refs = App.pendingRefs.slice();
      var preset = App.getSessionAgent ? App.getSessionAgent(App.currentSessionId) : null;
      await window.AgentClient.call("chat.send", { messages: [{ role: "user", content: text }], sessionId: App.currentSessionId, autonomy: App.getAutonomyMode(), activity: App.getActivityMode(), references: refs, effort: App.computeEffort(), model: (App.modelSelector && App.modelSelector.value ? App.modelSelector.value : undefined), agentId: preset ? preset.id : undefined }, App.onChatEvent);
      App.pendingRefs = []; App.renderRefChips();
    } catch (e) {
      console.error("chat failed:", e);
      (window.AgentMarkdown ? AgentMarkdown.append(App.ensureAnswer(), "[出错] " + (e && e.message ? e.message : e)) : App.appendMessage("assistant", "[出错] " + (e && e.message ? e.message : e)));
      App.flushLiveMarkdown();
      App.resetLive();
    }
  };

  // ---------- 重新生成本轮回复 ----------
  // 参照移动端：废弃当前尾巴 → 从最后一条用户消息分出新尾巴 → 省略 messages 触发 resumeTail。
  App.regenerate = async function regenerate() {
    var sessionId = App.currentSessionId;
    if (App.isBare() || sessionId == null) return;
    var btn = document.getElementById("regenerateBtn");
    if (btn && btn.disabled) return;
    var state = null;
    try { state = await window.AgentClient.call("turn.state", { session_id: sessionId }); } catch (e) { state = null; }
    if (state && (state.phase === "running" || state.phase === "paused")) {
      App.toast("本轮仍在进行，请先等待或停止", { kind: "warn" });
      return;
    }
    if (btn) btn.disabled = true;
    try {
      var tail = await window.AgentClient.call("session.tail", { session_id: sessionId });
      var lastUser = tail && tail.last_user_message_id;
      if (lastUser == null) { App.toast("本会话还没有可重新生成的提问", { kind: "warn" }); return; }
      var preset = App.getSessionAgent ? App.getSessionAgent(sessionId) : null;
      await window.AgentClient.call("session.discard", { session_id: sessionId });
      var branch = await window.AgentClient.call("session.branch", {
        session_id: sessionId,
        from_message_id: lastUser,
      });
      App.setSessionAgent(branch.id, preset ? preset.id : "", preset ? preset.name : "");
      await App.loadWorkspaces();
      var node = document.querySelector('.session-item[data-id="' + branch.id + '"]');
      await App.selectSession(branch, node);
      // 历史已渲染到最后一条用户消息：续在同一 turn 下追加新的步骤，不重复显示提问。
      App.markUserActivity();
      App.resetLive();
      var turns = App.chatTab.querySelectorAll(".turn");
      var lastTurn = turns.length ? turns[turns.length - 1] : null;
      if (!lastTurn) { lastTurn = App.makeEl("turn", "turn"); App.chatTab.appendChild(lastTurn); }
      App.liveTurn = lastTurn;
      App.liveStep = App.makeEl("step", "step");
      App.liveTurn.appendChild(App.liveStep);
      App.liveResponse = App.makeEl("model-response", "model-response");
      App.liveStep.appendChild(App.liveResponse);
      App.liveAnswer = null; App.liveCards = {};
      await window.AgentClient.call("chat.send", {
        sessionId: branch.id,
        autonomy: App.getAutonomyMode(),
        activity: App.getActivityMode(),
        effort: App.computeEffort(),
        model: (App.modelSelector && App.modelSelector.value ? App.modelSelector.value : undefined),
        agentId: preset ? preset.id : undefined,
      }, App.onChatEvent);
    } catch (e) {
      console.error("regenerate failed:", e);
      App.reportError("重新生成失败", e);
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  App.initRegenerate = function initRegenerate() {
    var btn = document.getElementById("regenerateBtn");
    if (btn) btn.addEventListener("click", App.regenerate);
  };

  App.initComposer = function initComposer() {
    // pause-ui.js owns the button (send / pause / resume); App.onSend is the
    // send-only path it falls back to.
    if (App.sendBtn && App.onSendOrPause) App.sendBtn.addEventListener("click", App.onSendOrPause);
    else if (App.sendBtn) App.sendBtn.addEventListener("click", App.onSend);
    if (App.input) App.input.addEventListener("keydown", function (e) {
      App.markUserActivity();
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (App.onSendOrPause) App.onSendOrPause(); else App.onSend(); }
    });
  };

  // ---------- 表头紧凑模式：ResizeObserver + 内容自然宽度测量（D6） ----------
  App.initHeaderCompact = function initHeaderCompact() {
    App.renderActivityIndicator();
    var p = document.getElementById("presenceSwitch");
    if (p) App.setPresenceMode(p.getAttribute("data-mode") || "in");
    var a = document.getElementById("autonomySwitch");
    if (a) App.setAutonomyMode(a.getAttribute("data-mode") || "supervised");

    var header = document.querySelector(".chat-header");
    if (!header || typeof ResizeObserver === "undefined") return;

    var leftGroup = header.querySelector(".header-left-group");
    var rightGroup = header.querySelector(".header-controls-group");
    var labelEls = ["sessionModeIndicator", "sessionAgentIndicator", "activityIndicator", "presenceSwitch", "autonomySwitch"]
      .map(function (id) { return document.getElementById(id); })
      .filter(Boolean);

    // 量出某档下控件组的自然总宽；量完立即恢复当前档，不产生可见闪烁。
    // 各项按自然宽参与 flex 分配，总宽即控件组所需宽度。
    function measureTierWidth(level) {
      var previous = App.headerDensity || 0;
      var previousAttr = header.getAttribute("data-density");
      App.headerDensity = level;
      header.setAttribute("data-density", String(level));
      labelEls.forEach(function (el) { App.applyLabel(el); });
      var width = rightGroup ? rightGroup.scrollWidth : 0;
      App.headerDensity = previous;
      if (previousAttr == null) header.removeAttribute("data-density");
      else header.setAttribute("data-density", previousAttr);
      labelEls.forEach(function (el) { App.applyLabel(el); });
      return width;
    }

    var HYSTERESIS = 20;
    var scheduled = false;
    function evaluate() {
      scheduled = false;
      if (!rightGroup) return;
      var avail = rightGroup.clientWidth;
      if (!avail) return;
      // 直接选出能放下的最高信息档：0 key:value / 1 仅 value / 2 图标。
      var widths = [measureTierWidth(0), measureTierWidth(1), measureTierWidth(2)];
      var target = 2;
      for (var level = 0; level <= 2; level += 1) {
        if (widths[level] <= avail) { target = level; break; }
      }
      var current = App.headerDensity || 0;
      if (target !== current) {
        if (target < current && widths[target] > avail - HYSTERESIS) target = current;
        else if (target > current && widths[current] <= avail + HYSTERESIS) target = current;
      }
      App.applyDensity(target);
    }
    function schedule() {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(evaluate);
    }
    App.scheduleHeaderEval = schedule;

    var ro = new ResizeObserver(schedule);
    ro.observe(header);
    schedule();
  };
})();
