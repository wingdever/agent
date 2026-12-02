"use strict";

// control-page: 从 ControlPlane 目录渲染管理命令，不硬编码命令名单。
// 页面只负责选命令、编辑 params、调用；授权、确认和审计都在服务端完成。

(function () {
  var App = (window.App = window.App || {});
  var state = { commands: [], selected: null, domain: "", query: "" };
  var nodes = {};

  function el(tag, cls, text, name) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    if (name) node.setAttribute("data-name", name);
    return node;
  }

  function valueLabel(value) {
    if (value == null) return "—";
    if (Array.isArray(value)) return value.join("、");
    return String(value);
  }

  function sample(schema, depth) {
    depth = depth || 0;
    if (!schema || typeof schema !== "object" || depth > 5) return null;
    if (schema.default !== undefined) return schema.default;
    if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
    if (schema.oneOf && schema.oneOf.length) return sample(schema.oneOf[0], depth + 1);
    if (schema.anyOf && schema.anyOf.length) return sample(schema.anyOf[0], depth + 1);
    var type = schema.type;
    if (type === "string") return "";
    if (type === "number" || type === "integer") return 0;
    if (type === "boolean") return false;
    if (type === "array") return [];
    if (type === "object" || (!type && schema.properties)) {
      var out = {};
      (schema.required || []).forEach(function (key) {
        out[key] = sample((schema.properties || {})[key], depth + 1);
      });
      return out;
    }
    return null;
  }

  function paramsText(command) {
    return JSON.stringify(sample(command.params), null, 2) || "{}";
  }

  function renderList() {
    nodes.list.textContent = "";
    var filtered = state.commands.filter(function (command) {
      if (state.domain && command.domain !== state.domain) return false;
      if (state.query && command.name.toLowerCase().indexOf(state.query.toLowerCase()) === -1 &&
          (command.summary || "").toLowerCase().indexOf(state.query.toLowerCase()) === -1) return false;
      return true;
    });
    var groups = Object.create(null);
    filtered.forEach(function (command) {
      if (!groups[command.domain]) groups[command.domain] = [];
      groups[command.domain].push(command);
    });
    Object.keys(groups).sort().forEach(function (domain) {
      nodes.list.appendChild(el("div", "control-domain", domain, "control-domain"));
      groups[domain].forEach(function (command) {
        var button = el("button", "control-command", null, "control-command");
        button.type = "button";
        if (state.selected && state.selected.name === command.name) button.classList.add("active");
        button.appendChild(el("span", "control-command-name", command.name));
        button.appendChild(el("span", "control-command-risk risk-" + command.risk, command.risk));
        button.addEventListener("click", function () { select(command); });
        nodes.list.appendChild(button);
      });
    });
    if (!filtered.length) nodes.list.appendChild(el("div", "control-empty", "没有匹配的命令"));
  }

  function select(command) {
    state.selected = command;
    renderList();
    renderEditor();
  }

  function renderEditor() {
    nodes.editor.textContent = "";
    var command = state.selected;
    if (!command) {
      nodes.editor.appendChild(el("div", "control-empty", "从左侧目录选择一条命令"));
      return;
    }
    var head = el("div", "control-editor-head", null, "control-editor-head");
    head.appendChild(el("div", "control-title", command.name, "control-title"));
    head.appendChild(el("div", "control-summary", command.summary || ""));
    nodes.editor.appendChild(head);

    var badges = el("div", "control-badges", null, "control-badges");
    [command.domain, command.kind, "risk:" + command.risk, "confirm:" + command.confirmation]
      .forEach(function (text) { badges.appendChild(el("span", "control-badge", text)); });
    if (command.expose && command.expose.agent) badges.appendChild(el("span", "control-badge ok", "agent"));
    if (command.expose && command.expose.remote) badges.appendChild(el("span", "control-badge ok", "remote"));
    nodes.editor.appendChild(badges);

    nodes.editor.appendChild(el("div", "control-label", "scopes: " + (command.scopes || []).join(" / "), "control-scopes"));
    nodes.editor.appendChild(el("div", "control-label", "params schema", "control-schema-label"));
    nodes.editor.appendChild(el("pre", "control-schema", JSON.stringify(command.params || {}, null, 2), "control-schema"));

    nodes.input = el("textarea", "control-params", null, "control-params");
    nodes.input.value = paramsText(command);
    nodes.input.spellcheck = false;
    nodes.input.rows = 10;
    nodes.editor.appendChild(nodes.input);

    var actions = el("div", "control-actions", null, "control-actions");
    var run = el("button", "control-run", "执行", "control-run");
    run.type = "button";
    run.addEventListener("click", invoke);
    var reset = el("button", "control-reset", "重置 params", "control-reset");
    reset.type = "button";
    reset.addEventListener("click", function () { nodes.input.value = paramsText(command); });
    actions.appendChild(run);
    actions.appendChild(reset);
    nodes.editor.appendChild(actions);

    nodes.output = el("pre", "control-output", "结果会显示在这里。", "control-output");
    nodes.editor.appendChild(nodes.output);
  }

  async function invoke() {
    var command = state.selected;
    if (!command) return;
    var params;
    try {
      params = JSON.parse(nodes.input.value || "{}");
    } catch (error) {
      nodes.output.textContent = "JSON 解析失败：" + error.message;
      return;
    }
    nodes.output.textContent = "执行中…";
    try {
      var result = await window.AgentClient.call(command.name, params);
      nodes.output.textContent = result === undefined ? "(ok, no result)" : JSON.stringify(result, null, 2);
    } catch (error) {
      nodes.output.textContent = "执行失败：" + ((error && error.message) || String(error));
    }
  }

  function load() {
    nodes.list.textContent = "加载控制面目录…";
    window.AgentClient.controlCatalog({ withParams: true }).then(function (commands) {
      state.commands = (Array.isArray(commands) ? commands : []).filter(function (command) {
        return command && command.name !== "control.confirm";
      });
      var domains = Object.create(null);
      state.commands.forEach(function (command) { domains[command.domain] = true; });
      nodes.domain.textContent = "";
      nodes.domain.appendChild(el("option", null, "全部域"));
      Object.keys(domains).sort().forEach(function (domain) {
        nodes.domain.appendChild(el("option", null, domain));
      });
      nodes.count.textContent = state.commands.length + " 条命令";
      select(state.commands[0] || null);
    }).catch(function (error) {
      nodes.list.textContent = "加载失败：" + ((error && error.message) || String(error));
    });
  }

  function build() {
    var page = el("div", "control-page", null, "control-page");
    var body = el("div", "control-body", null, "control-body");
    var listPane = el("div", "control-list-pane", null, "control-list-pane");
    var filters = el("div", "control-filters", null, "control-filters");
    nodes.domain = el("select", "control-domain-select", null, "control-domain-select");
    nodes.domain.addEventListener("change", function () { state.domain = nodes.domain.value; renderList(); });
    nodes.query = el("input", "control-search", null, "control-search");
    nodes.query.placeholder = "搜索命令或说明…";
    nodes.query.addEventListener("input", function () { state.query = nodes.query.value; renderList(); });
    filters.appendChild(nodes.domain);
    filters.appendChild(nodes.query);
    listPane.appendChild(filters);
    nodes.count = el("div", "control-count", null, "control-count");
    listPane.appendChild(nodes.count);
    nodes.list = el("div", "control-list", null, "control-list");
    listPane.appendChild(nodes.list);

    nodes.editor = el("div", "control-editor", null, "control-editor");
    App.mountMetaSidebarPage("meta-control", listPane);
    body.appendChild(nodes.editor);
    page.appendChild(body);
    load();
    return page;
  }

  App.initControlUI = function initControlUI() {
    if (typeof App.registerMetaPage !== "function") return;
    App.registerMetaPage({ name: "meta-control", title: "控制面", order: 1, mount: build });
  };
  App.controlUI = { reload: load };
})();
