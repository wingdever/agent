"use strict";

// agents-page: persistent agent profiles ("智能"). A profile is configuration
// only; the runtime agent stays session-scoped. Channel instances bind a
// profile id in user/channel-bindings.json and each turn uses that profile's
// persona / model / effort / tool whitelist.

(function () {
  var App = (window.App = window.App || {});

  App.initAgentsUI = function initAgentsUI() {
    var page = document.getElementById("agentsPage");
    var listEl = document.getElementById("agentsList");
    if (listEl && window.App.mountSidebarPane) window.App.mountSidebarPane("agents", listEl);
    var editorEl = document.getElementById("agentsEditor");

    if (!page || !listEl || !editorEl) {
      App.agentsUI = { onViewChange: function () {}, reload: function () {} };
      return;
    }

    var state = {
      main: {}, agents: [], providers: [], toolNames: [], defaultToolNames: [], coreNodes: [], allNodes: [],
      mainHooks: [], builtins: [], engine: {},
      selectedId: "main", tab: "config", loaded: false,
    };
    var DEFAULT_HOOKS = [
      { on: "assemble-input", slot: "before", target: "builtin.translate-input" },
      { on: "model-call", slot: "after", target: "builtin.translate-output" },
    ];

    function el(tag, cls, text, name) {
      var node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      if (name) node.setAttribute("data-name", name);
      return node;
    }

    function input(tag, name, cls, value) {
      var node = el(tag, cls || null, null, name);
      if (node.tagName === "TEXTAREA") node.value = value || "";
      else node.value = value || "";
      return node;
    }

    function instructionSections(agent) {
      if (agent && agent.instructionSections && typeof agent.instructionSections === "object") {
        return agent.instructionSections;
      }
      return {
        preamble: (agent && (agent.instructions || agent.prompt)) || "",
        policy: "", workflow: "", output: "",
      };
    }

    function joinInstructions(parts) {
      var out = [];
      var preamble = String(parts.preamble || "").trim();
      if (preamble) out.push(preamble);
      [["Policy", "policy"], ["Workflow", "workflow"], ["Output", "output"]].forEach(function (pair) {
        var body = String(parts[pair[1]] || "").trim();
        if (body) out.push("## " + pair[0] + "\n\n" + body);
      });
      return out.join("\n\n");
    }

    function toolsModeOf(agent, isMain) {
      var mode = agent && agent.toolsMode;
      if (mode === "none" || mode === "selected" || mode === "all") return mode;
      var tools = agent && Array.isArray(agent.tools) ? agent.tools : [];
      if (tools.length) return "selected";
      return isMain ? "all" : "none";
    }

    function selected() {
      if (state.selectedId === "main") return Object.assign({ id: "main", name: "主智能", isMain: true }, state.main);
      if (state.selectedId === "__new__") return null;
      for (var i = 0; i < state.agents.length; i += 1) {
        if (state.agents[i].id === state.selectedId) return state.agents[i];
      }
      return null;
    }

    function load() {
      Promise.all([
        window.AgentClient.call("agent.list", {}).catch(function () { return { main: {}, agents: [] }; }),
        window.AgentClient.call("config.providers.get", {}).catch(function () { return []; }),
        window.AgentClient.call("tools.list", {}).catch(function () { return []; }),
        window.AgentClient.call("loops.get", {}).catch(function () { return { nodes: [] }; }),
      ]).then(function (results) {
        state.main = (results[0] && results[0].main) || {};
        state.agents = (results[0] && results[0].agents) || [];
        state.providers = results[1] || [];
        var toolCatalog = results[2] || [];
        state.toolNames = toolCatalog.map(function (tool) { return tool.name; }).filter(Boolean);
        state.defaultToolNames = toolCatalog
          .filter(function (tool) { return tool && tool.defaultVisible !== false; })
          .map(function (tool) { return tool.name; })
          .filter(Boolean);
        var loopsData = results[3] || {};
        var nodes = loopsData.nodes || [];
        state.coreNodes = nodes.filter(function (node) { return node.type !== "builtin"; }).map(function (node) { return node.id; });
        state.allNodes = nodes.map(function (node) { return node.id; });
        state.builtins = loopsData.builtins || [];
        state.engine = loopsData;
        state.mainHooks = (Array.isArray(loopsData.hooks) ? loopsData.hooks : []).map(function (hook) {
          return { on: hook.on, slot: hook.slot, target: hook.target };
        });
        state.loaded = true;
        var found = state.selectedId === "main" || state.agents.some(function (a) { return a.id === state.selectedId; });
        if (!found) state.selectedId = "main";
        render();
      }).catch(function (err) {
        if (App.reportError) App.reportError("加载智能配置档失败", err);
      });
    }

    function renderList() {
      listEl.textContent = "";
      var head = el("div", "agents-list-head", "智能配置档", "agents-list-head");
      listEl.appendChild(head);
      var add = el("button", "agents-new-btn", "+ 新建", "agents-new-btn");
      add.type = "button";
      add.addEventListener("click", function () {
        state.selectedId = "__new__";
        render();
      });
      listEl.appendChild(add);
      var mainItem = el("button", "agents-list-item agents-main-item", null, "agents-main-item");
      mainItem.type = "button";
      if (state.selectedId === "main") mainItem.classList.add("active");
      mainItem.appendChild(el("span", "agents-list-name", "主智能（默认）", "agents-list-name"));
      mainItem.appendChild(el("span", "agents-list-id", "agents/main/config.json", "agents-list-id"));
      mainItem.addEventListener("click", function () {
        state.selectedId = "main";
        render();
      });
      listEl.appendChild(mainItem);
      if (!state.agents.length) {
        listEl.appendChild(el("div", "agents-empty", "agents/ 下还没有其它代理，点「新建」创建", "agents-empty"));
        return;
      }
      state.agents.forEach(function (agent) {
        var item = el("button", "agents-list-item", null, "agents-list-item");
        item.type = "button";
        if (agent.id === state.selectedId) item.classList.add("active");
        item.appendChild(el("span", "agents-list-name", agent.name || agent.id, "agents-list-name"));
        item.appendChild(el("span", "agents-list-id", agent.id, "agents-list-id"));
        item.addEventListener("click", function () {
          state.selectedId = agent.id;
          render();
        });
        listEl.appendChild(item);
      });
    }

    function renderEditor() {
      editorEl.textContent = "";
      var agent = selected();
      var isNew = !agent;
      var isMain = !!(agent && agent.isMain);
      var title = el("div", "agents-editor-title", isNew ? "新建代理" : (isMain ? "主智能（默认）" : "编辑代理"), "agents-editor-title");
      editorEl.appendChild(title);

      var tabBar = el("div", "agents-tabs", null, "agents-tabs");
      var configTabBtn = el("button", "agents-tab", "配置", "agents-tab-config");
      var promptTabBtn = el("button", "agents-tab", "提示词", "agents-tab-prompt");
      var graphTabBtn = el("button", "agents-tab", "流程图", "agents-tab-graph");
      configTabBtn.type = "button";
      promptTabBtn.type = "button";
      graphTabBtn.type = "button";
      var configPanel = el("div", "agents-panel", null, "agents-config-panel");
      var promptPanel = el("div", "agents-panel", null, "agents-prompt-panel");
      var graphPanel = el("div", "agents-panel", null, "agents-graph-panel");
      function switchTab(tab) {
        state.tab = tab;
        configTabBtn.classList.toggle("active", tab === "config");
        promptTabBtn.classList.toggle("active", tab === "prompt");
        graphTabBtn.classList.toggle("active", tab === "flow");
        configPanel.hidden = tab !== "config";
        promptPanel.hidden = tab !== "prompt";
        graphPanel.hidden = tab !== "flow";
      }
      configTabBtn.addEventListener("click", function () { switchTab("config"); });
      promptTabBtn.addEventListener("click", function () { switchTab("prompt"); });
      graphTabBtn.addEventListener("click", function () { switchTab("flow"); });
      tabBar.appendChild(configTabBtn);
      tabBar.appendChild(promptTabBtn);
      tabBar.appendChild(graphTabBtn);
      editorEl.appendChild(tabBar);

      var idInput = input("input", "agent-id-input", "agents-input", isMain ? "" : (agent && agent.id));
      idInput.placeholder = "小写字母/数字/短横线，如 support-bot";
      idInput.disabled = !isNew;
      var nameInput = input("input", "agent-name-input", "agents-input", agent && agent.name);
      nameInput.placeholder = "显示名称，如 客服助手";
      var identityInput = input("textarea", "agent-identity-input", "agents-textarea", agent && agent.identity);
      identityInput.placeholder = "系统提示身份段；留空使用内置默认";
      identityInput.rows = 3;
      var personaInput = input("textarea", "agent-persona-input", "agents-textarea", agent && agent.persona);
      personaInput.placeholder = "注入系统提示的 persona 段：角色、语气、边界";
      personaInput.rows = 6;
      var providerInput = input("select", "agent-provider-input", "agents-select");
      var autoProvider = el("option", null, "自动选择", null);
      autoProvider.value = "";
      providerInput.appendChild(autoProvider);
      state.providers.forEach(function (provider) {
        var option = el("option", null, provider.name, null);
        option.value = provider.name;
        if (agent && agent.provider === provider.name) option.selected = true;
        providerInput.appendChild(option);
      });
      var modelInput = input("input", "agent-model-input", "agents-input", agent && agent.model);
      modelInput.placeholder = "留空使用全局设置";
      var effortInput = input("select", "agent-effort-input", "agents-select");
      ["", "low", "medium", "high"].forEach(function (value) {
        var option = el("option", null, value || "全局", null);
        option.value = value;
        if ((agent && agent.effort || "") === value) option.selected = true;
        effortInput.appendChild(option);
      });
      var toolsInput = input("textarea", "agent-tools-input", "agents-textarea", agent && Array.isArray(agent.tools) ? agent.tools.join("\n") : "");
      toolsInput.rows = 6;
      var initialToolsMode = toolsModeOf(agent, isMain);
      var toolsModeBox = el("div", "agents-radio-group", null, "agent-tools-mode");
      var toolsModeRadios = {};
      [["none", "空集：不配置任何工具"], ["selected", "选集：只启用下面列出的工具"], ["all", "全集：全部默认可见工具"]].forEach(function (pair) {
        var radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "agent-tools-mode";
        radio.value = pair[0];
        radio.checked = pair[0] === initialToolsMode;
        toolsModeRadios[pair[0]] = radio;
        var label = el("label", "agents-radio");
        label.appendChild(radio);
        label.appendChild(document.createTextNode(pair[1]));
        toolsModeBox.appendChild(label);
      });
      var instructionParts = instructionSections(agent);
      var preambleInput = input("textarea", "agent-instructions-preamble", "agents-textarea", instructionParts.preamble);
      preambleInput.placeholder = "可选：三段之外的通用说明；兼容旧版未分块的 instructions";
      preambleInput.rows = 4;
      var policyInput = input("textarea", "agent-instructions-policy", "agents-textarea", instructionParts.policy);
      policyInput.placeholder = "Policy：这个 agent 特有的硬规则、禁区、升级条件";
      policyInput.rows = 5;
      var workflowInput = input("textarea", "agent-instructions-workflow", "agents-textarea", instructionParts.workflow);
      workflowInput.placeholder = "Workflow：稳定流程；超过一屏建议下沉到 skill";
      workflowInput.rows = 7;
      var outputInput = input("textarea", "agent-instructions-output", "agents-textarea", instructionParts.output);
      outputInput.placeholder = "Output：引用格式、字段、路径、长度上限等硬性输出形状";
      outputInput.rows = 4;

      var hooksBox = el("div", "agents-hooks", null, "agents-hooks");
      var topologyHost = el("div", null, null, "agents-topology");
      function selectedHooks() {
        if (isMain) return state.mainHooks;
        return agent && Array.isArray(agent.loops) ? agent.loops : [];
      }
      function collectHooks() {
        var hooks = [];
        Array.prototype.forEach.call(hooksBox.querySelectorAll("[data-name='agents-hook-row']"), function (row) {
          var on = row.querySelector("[data-name='hook-on']").value;
          var slot = row.querySelector("[data-name='hook-slot']").value;
          var target = row.querySelector("[data-name='hook-target']").value;
          if (on && slot && target) hooks.push({ on: on, slot: slot, target: target });
        });
        return hooks;
      }
      function refreshTopology() {
        var hooks = collectHooks();
        if (App.renderLoopTopology) {
          App.renderLoopTopology(topologyHost, hooks, { builtins: state.builtins, engine: state.engine });
        }
      }
      function fillSelect(select, ids, current) {
        ids.forEach(function (id) {
          var option = el("option", null, id, null);
          option.value = id;
          if (id === current) option.selected = true;
          select.appendChild(option);
        });
        if (current && ids.indexOf(current) < 0) {
          var stale = el("option", null, current + "（已失效）", null);
          stale.value = current;
          stale.selected = true;
          select.appendChild(stale);
        }
      }
      function addHookRow(hook) {
        var row = el("div", "agents-hook-row", null, "agents-hook-row");
        var onSel = el("select", "agents-select", null, "hook-on");
        fillSelect(onSel, state.coreNodes, hook && hook.on);
        var slotSel = el("select", "agents-select", null, "hook-slot");
        ["before", "after", "onError"].forEach(function (value) {
          var option = el("option", null, value, null);
          option.value = value;
          if (value === (hook && hook.slot)) option.selected = true;
          slotSel.appendChild(option);
        });
        var targetSel = el("select", "agents-select", null, "hook-target");
        fillSelect(targetSel, state.allNodes, hook && hook.target);
        var remove = el("button", "agents-hook-remove", "移除", "agents-hook-remove");
        remove.type = "button";
        remove.addEventListener("click", function () { row.parentNode.removeChild(row); refreshTopology(); });
        [onSel, slotSel, targetSel].forEach(function (select) {
          select.addEventListener("change", refreshTopology);
        });
        row.appendChild(onSel);
        row.appendChild(slotSel);
        row.appendChild(targetSel);
        row.appendChild(remove);
        hooksBox.appendChild(row);
        refreshTopology();
      }
      selectedHooks().forEach(addHookRow);
      var addHook = el("button", "agents-hook-add", "+ 添加钩子", "agents-hook-add");
      addHook.type = "button";
      addHook.addEventListener("click", function () {
        addHookRow({ on: state.coreNodes[0], slot: "after", target: state.allNodes[0] });
      });
      hooksBox.appendChild(addHook);
      refreshTopology();

      var configFields = [
        ["名称", nameInput],
        ["provider", providerInput],
        ["模型", modelInput],
        ["推理等级", effortInput],
        ["工具范围", toolsModeBox],
        ["工具白名单", toolsInput],
      ];
      if (!isMain) configFields.unshift(["id", idInput]);
      var promptFields = [
        ["identity", identityInput],
        ["persona", personaInput],
        ["instructions · 前置说明", preambleInput],
        ["instructions · Policy", policyInput],
        ["instructions · Workflow", workflowInput],
        ["instructions · Output", outputInput],
      ];
      var toolsHint = el("div", "agents-hint", "", "agents-tools-hint");
      function currentToolsMode() {
        var checked = toolsModeBox.querySelector("input[name='agent-tools-mode']:checked");
        return checked ? checked.value : initialToolsMode;
      }
      function syncToolsMode() {
        var mode = currentToolsMode();
        toolsInput.disabled = mode !== "selected";
        if (mode === "all") {
          toolsInput.placeholder = "全集由系统解析，不需要填写工具名";
          toolsHint.textContent = "全集：全部默认可见工具（" + state.defaultToolNames.length + " 个），随工具注册表变化。默认可见工具：" + (state.defaultToolNames.join("、") || "（无）");
        } else if (mode === "none") {
          toolsInput.placeholder = "空集：模型看不到任何工具";
          toolsHint.textContent = "空集：本轮不配置任何工具。";
        } else {
          toolsInput.placeholder = "每行一个工具名，只启用列出的工具";
          toolsHint.textContent = "选集：仅列出的工具可用。可用工具名：" + (state.toolNames.join("、") || "（无）");
        }
      }
      Object.keys(toolsModeRadios).forEach(function (mode) {
        toolsModeRadios[mode].addEventListener("change", syncToolsMode);
      });
      syncToolsMode();
      configFields.forEach(function (pair) {
        var row = el("div", "agents-field", null, "agents-field");
        row.appendChild(el("span", "agents-field-label", pair[0], "agents-field-label"));
        row.appendChild(pair[1]);
        configPanel.appendChild(row);
        if (pair[1] === toolsInput) configPanel.appendChild(toolsHint);
      });
      promptFields.forEach(function (pair) {
        var row = el("div", "agents-field", null, "agents-field");
        row.appendChild(el("span", "agents-field-label", pair[0], "agents-field-label"));
        row.appendChild(pair[1]);
        promptPanel.appendChild(row);
      });
      promptPanel.appendChild(el("div", "agents-hint",
        "identity 定义身份与权限；persona 只负责口吻；instructions 分 Policy / Workflow / Output，空块不注入。",
        "agents-prompt-hint"));

      var topologyRow = el("div", "agents-field", null, "agents-field");
      topologyRow.appendChild(el("span", "agents-field-label", "节点流图（当前档）", "agents-field-label"));
      topologyRow.appendChild(topologyHost);
      graphPanel.appendChild(topologyRow);
      var hookRow = el("div", "agents-field", null, "agents-field");
      hookRow.appendChild(el("span", "agents-field-label", "loops 钩子（on / slot / target）", "agents-field-label"));
      hookRow.appendChild(hooksBox);
      graphPanel.appendChild(hookRow);
      if (isMain) {
        var resetHooks = el("button", "agents-hook-add", "恢复默认 hooks", "agents-reset-hooks");
        resetHooks.type = "button";
        resetHooks.addEventListener("click", function () {
          App.uiConfirm("恢复主档默认的两个翻译 hook？当前编辑将被替换。").then(function (ok) {
            if (!ok) return;
            return window.AgentClient.call("loops.upsert", { payload: { hooks: DEFAULT_HOOKS } })
              .then(load)
              .catch(function (err) { App.reportError("恢复默认失败", err); });
          });
        });
        hookRow.appendChild(resetHooks);
      }

      editorEl.appendChild(configPanel);
      editorEl.appendChild(promptPanel);
      editorEl.appendChild(graphPanel);
      switchTab(state.tab);

      var actions = el("div", "agents-actions", null, "agents-actions");
      var save = el("button", "agents-save-btn", "保存", "agents-save-btn");
      save.type = "button";
      save.addEventListener("click", function () {
        var payload = {
          name: nameInput.value.trim(),
          identity: identityInput.value,
          persona: personaInput.value,
          instructions: joinInstructions({
            preamble: preambleInput.value,
            policy: policyInput.value,
            workflow: workflowInput.value,
            output: outputInput.value,
          }),
          provider: providerInput.value,
          model: modelInput.value.trim(),
          effort: effortInput.value,
          toolsMode: currentToolsMode(),
          tools: currentToolsMode() === "selected"
            ? toolsInput.value.split("\n").map(function (s) { return s.trim(); }).filter(Boolean)
            : [],
        };
        var hooks = collectHooks();
        var request;
        if (isMain) {
          // 主档的 hooks 存在 agents/main/loops.json，由 loops.upsert 写；config/tools/instructions 走 agent.upsert。
          request = window.AgentClient.call("agent.upsert", { payload: payload }).then(function (saved) {
            return window.AgentClient.call("loops.upsert", { payload: { hooks: hooks } }).then(function () { return saved; });
          });
        } else {
          payload.id = isNew ? idInput.value.trim() : agent.id;
          payload.loops = hooks;
          request = window.AgentClient.call("agent.upsert", { payload: payload });
        }
        request.then(function (saved) {
          if (App.toast) App.toast("已保存 " + ((isMain && "主智能") || saved.name || saved.id));
          state.selectedId = isMain ? "main" : saved.id;
          load();
        }).catch(function (err) {
          if (App.reportError) App.reportError("保存配置档失败", err);
        });
      });
      actions.appendChild(save);
      if (!isNew && !isMain) {
        var remove = el("button", "agents-delete-btn", "删除", "agents-delete-btn");
        remove.type = "button";
        remove.addEventListener("click", function () {
          App.uiConfirm("删除配置档「" + agent.name + "」？被通道绑定的配置档不能删除。").then(function (ok) {
            if (!ok) return;
            return window.AgentClient.call("agent.delete", { id: agent.id }).then(function () {
              state.selectedId = null;
              load();
            }).catch(function (err) {
              if (App.reportError) App.reportError("删除配置档失败", err);
            });
          });
        });
        actions.appendChild(remove);
      }
      editorEl.appendChild(actions);
      editorEl.appendChild(el("div", "agents-hint", "主档存 agents/main/，通用基座存 agent/，其它代理存 agents/<id>/；二者均为 {config.json,instructions.md,tools.json,loops.json} 同构结构。配置只在新的平台会话生效，已有会话继续使用原有 system prompt。", "agents-hint"));
    }

    function render() {
      renderList();
      renderEditor();
    }

    App.agentsUI = {
      onViewChange: function (name) { if (name === "agents" && !state.loaded) load(); },
      reload: load,
    };
    render();
  };
})();
