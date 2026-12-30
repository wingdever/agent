"use strict";
// flow-canvas: 节点图编排画布（docs/flow/flow.md）。
//
// 与 agent 层的会话、轨迹、工具卡片完全无关：本文件只通过 flow.* RPC 读写
// 图定义与执行，界面由一个覆盖层（列表 + 画布 + 属性面板）组成。
//
// 画布自己实现，不依赖 React：节点是绝对定位的 div，边是一条 SVG path，
// 拖节点改 position，从输出口拖到输入口建边，中键或空格拖平移、滚轮缩放。
(function () {
  function ready(fn) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn);
    else fn();
  }

  // ---- small DOM helper (same shape as tools-ui.js) ----
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    attrs = attrs || {};
    for (var k in attrs) {
      if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
      var v = attrs[k];
      if (v == null) continue;
      if (k === "className") e.className = v;
      else if (k === "dataset") { for (var d in v) e.setAttribute("data-" + d, v[d]); }
      else if (k === "html") e.innerHTML = v;
      else if (k === "onclick") e.addEventListener("click", v);
      else if (k === "oninput") e.addEventListener("input", v);
      else if (k === "value") e.value = v;
      else if (k === "style") { for (var s in v) e.style[s] = v[s]; }
      else if (k === "checked" || k === "disabled") e[k] = !!v;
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

  function api(name, params) {
    return window.AgentClient.call(name, params || {});
  }

  // Streaming call: the transport routes every server event to `onEvent` and
  // resolves with the final `result` event.
  function apiStream(name, params, onEvent) {
    return window.AgentClient.call(name, params || {}, onEvent);
  }

  // ---- module state ----
  var state = {
    open: false,
    types: {},          // flow.nodeTypes()
    flows: [],          // flow.list()
    flow: null,         // { id, name, description, definition } 当前编辑
    selected: null,     // 选中节点 id
    run: null,          // { runId, nodeStatus: { nodeId: status } }
    view: { x: 0, y: 0, scale: 1 },
    dirty: false,        // 有未保存改动（新建未保存的流程图同样算）
  };

  var dom = {};          // page / list / canvas / svg / panel / status

  // ---- 图模型辅助 ----

  function newId(prefix) {
    return prefix + "_" + Math.random().toString(36).slice(2, 9);
  }

  function emptyDefinition() {
    return {
      nodes: [
        { id: "start_1", type: "start", position: { x: 60, y: 120 }, data: {} },
        { id: "end_1", type: "end", position: { x: 560, y: 120 }, data: {} },
      ],
      edges: [],
    };
  }

  function definition() {
    if (!state.flow.definition) state.flow.definition = emptyDefinition();
    return state.flow.definition;
  }

  function nodeById(id) {
    return definition().nodes.filter(function (n) { return n.id === id; })[0] || null;
  }

  // 每个节点的端口坐标（画布坐标系，未乘缩放）
  var NODE_W = 180;
  var HEADER_H = 30;
  var PORT_ROW_H = 22;
  var STAGE_LABELS = { retrieve: "知识检索与写回", answer: "用户回答" };

  function nodeRows(node) {
    var type = state.types[node.type] || { inputs: [], outputs: [] };
    return Math.max(type.inputs.length, type.outputs.length);
  }

  function nodeHeight(node) {
    return HEADER_H + PORT_ROW_H * nodeRows(node) + 8;
  }

  function renderStages(def) {
    var boxes = {};
    def.nodes.forEach(function (node) {
      if (!Object.prototype.hasOwnProperty.call(STAGE_LABELS, node.stage)) return;
      var box = boxes[node.stage] || (boxes[node.stage] = {
        minX: node.position.x, minY: node.position.y,
        maxX: node.position.x + NODE_W, maxY: node.position.y + nodeHeight(node),
      });
      box.minX = Math.min(box.minX, node.position.x);
      box.minY = Math.min(box.minY, node.position.y);
      box.maxX = Math.max(box.maxX, node.position.x + NODE_W);
      box.maxY = Math.max(box.maxY, node.position.y + nodeHeight(node));
    });
    Object.keys(boxes).forEach(function (stage) {
      var box = boxes[stage];
      var pad = 18;
      var labelH = 24;
      dom.world.appendChild(el("div", {
        className: "flow-stage flow-stage-" + stage,
        style: {
          left: (box.minX - pad) + "px",
          top: (box.minY - pad - labelH) + "px",
          width: (box.maxX - box.minX + pad * 2) + "px",
          height: (box.maxY - box.minY + pad * 2 + labelH) + "px",
        },
      }, [el("div", { className: "flow-stage-label" }, STAGE_LABELS[stage])]));
    });
  }

  function portPoint(node, port, kind) {
    var ports = state.types[node.type] ? state.types[node.type][kind === "in" ? "inputs" : "outputs"] : [];
    var index = Math.max(0, ports.indexOf(port));
    return {
      x: node.position.x + (kind === "in" ? 0 : NODE_W),
      y: node.position.y + HEADER_H + PORT_ROW_H * index + PORT_ROW_H / 2,
    };
  }

  // ---- 渲染：画布 ----

  function applyView() {
    if (!dom.world) return;
    dom.world.style.transform =
      "translate(" + state.view.x + "px," + state.view.y + "px) scale(" + state.view.scale + ")";
  }

  function renderCanvas() {
    if (!dom.world) return;
    dom.world.innerHTML = "";
    dom.edges.innerHTML = "";
    dom.world.appendChild(dom.edges);
    var def = definition();

    renderStages(def);

    // edges first (so nodes paint above)
    def.edges.forEach(function (edge) {
      var from = nodeById(edge.source);
      var to = nodeById(edge.target);
      if (!from || !to) return;
      var a = portPoint(from, edge.sourcePort, "out");
      var b = portPoint(to, edge.targetPort, "in");
      var dx = Math.max(40, Math.abs(b.x - a.x) / 2);
      var d = "M" + a.x + "," + a.y + " C" + (a.x + dx) + "," + a.y + " " + (b.x - dx) + "," + b.y + " " + b.x + "," + b.y;
      var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      path.setAttribute("class", "flow-edge" + (edge.background ? " background" : "") + (state.selected && state.selected === edge.id ? " selected" : ""));
      if (edge.background) path.setAttribute("title", "后台分支（静默执行）");
      path.addEventListener("click", function (ev) {
        ev.stopPropagation();
        state.selected = edge.id;
        renderAll();
      });
      dom.edges.appendChild(path);
    });

    def.nodes.forEach(function (node) { dom.world.appendChild(renderNode(node)); });
  }

  function renderNode(node) {
    var type = state.types[node.type] || { label: node.type, inputs: [], outputs: [] };
    var status = state.run && state.run.nodeStatus[node.id];
    var box = el("div", {
      className: "flow-node" + (state.selected === node.id ? " selected" : "") + (status ? " " + status : ""),
      dataset: { nodeId: node.id },
      style: { left: node.position.x + "px", top: node.position.y + "px", width: NODE_W + "px" },
    });
    box.appendChild(el("div", { className: "flow-node-header" }, [
      el("span", { className: "flow-node-type" }, type.label || node.type),
      el("span", { className: "flow-node-id" }, node.id),
    ]));

    var body = el("div", { className: "flow-node-ports" });
    var rows = nodeRows(node);
    for (var i = 0; i < rows; i += 1) {
      var row = el("div", { className: "flow-port-row" });
      var inName = type.inputs[i];
      var outName = type.outputs[i];
      row.appendChild(inName
        ? el("span", { className: "flow-port flow-port-in", dataset: { port: inName, node: node.id } }, "● " + inName)
        : el("span", { className: "flow-port" }));
      row.appendChild(outName
        ? el("span", { className: "flow-port flow-port-out", dataset: { port: outName, node: node.id } }, outName + " ●")
        : el("span", { className: "flow-port" }));
      body.appendChild(row);
    }
    box.appendChild(body);

    box.addEventListener("mousedown", function (ev) {
      if (ev.target.closest && ev.target.closest(".flow-port")) return;
      startDragNode(ev, node);
    });
    box.addEventListener("click", function (ev) {
      ev.stopPropagation();
      state.selected = node.id;
      renderAll();
    });
    box.querySelectorAll(".flow-port-out").forEach(function (port) {
      port.addEventListener("mousedown", function (ev) {
        ev.stopPropagation();
        ev.preventDefault();
        startDragEdge(ev, node, port.getAttribute("data-port"));
      });
    });
    return box;
  }

  // ---- 拖拽：节点 ----

  function startDragNode(ev, node) {
    if (ev.button !== 0) return;
    ev.preventDefault();
    var startX = ev.clientX;
    var startY = ev.clientY;
    var originX = node.position.x;
    var originY = node.position.y;
    var moved = false;
    function move(e) {
      node.position.x = Math.round(originX + (e.clientX - startX) / state.view.scale);
      node.position.y = Math.round(originY + (e.clientY - startY) / state.view.scale);
      moved = true;
      renderCanvas();
    }
    function up() {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      if (moved) markFlowDirty();
    }
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  }

  // ---- 拖拽：连线 ----

  function startDragEdge(ev, node, portName) {
    var ghost = document.createElementNS("http://www.w3.org/2000/svg", "path");
    ghost.setAttribute("class", "flow-edge ghost");
    dom.edges.appendChild(ghost);
    var a = portPoint(node, portName, "out");
    var rect = dom.canvas.getBoundingClientRect();
    function movePoint(e) {
      var b = {
        x: (e.clientX - rect.left - state.view.x) / state.view.scale,
        y: (e.clientY - rect.top - state.view.y) / state.view.scale,
      };
      var dx = Math.max(40, Math.abs(b.x - a.x) / 2);
      ghost.setAttribute("d", "M" + a.x + "," + a.y + " C" + (a.x + dx) + "," + a.y + " " + (b.x - dx) + "," + b.y + " " + b.x + "," + b.y);
    }
    function move(e) {
      movePoint(e);
      var target = document.elementFromPoint(e.clientX, e.clientY);
      var inputPort = target && target.closest ? target.closest(".flow-port-in") : null;
      dom.world.querySelectorAll(".flow-port-in.drop").forEach(function (p) { p.classList.remove("drop"); });
      if (inputPort) inputPort.classList.add("drop");
    }
    function up(e) {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      ghost.remove();
      var target = document.elementFromPoint(e.clientX, e.clientY);
      var inputPort = target && target.closest ? target.closest(".flow-port-in") : null;
      if (!inputPort) return;
      var targetId = inputPort.getAttribute("data-node");
      var targetPort = inputPort.getAttribute("data-port");
      if (!targetId || targetId === node.id) return;
      definition().edges.push({
        id: newId("edge"),
        source: node.id,
        sourcePort: portName,
        target: targetId,
        targetPort: targetPort,
      });
      markFlowDirty();
      renderAll();
    }
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  }

  // ---- 平移 / 缩放 ----

  function bindCanvasNavigation() {
    dom.canvas.addEventListener("wheel", function (ev) {
      ev.preventDefault();
      var rect = dom.canvas.getBoundingClientRect();
      var factor = ev.deltaY < 0 ? 1.1 : 1 / 1.1;
      var next = Math.min(2.5, Math.max(0.3, state.view.scale * factor));
      var mx = ev.clientX - rect.left;
      var my = ev.clientY - rect.top;
      state.view.x = mx - (mx - state.view.x) * (next / state.view.scale);
      state.view.y = my - (my - state.view.y) * (next / state.view.scale);
      state.view.scale = next;
      applyView();
    }, { passive: false });

    dom.canvas.addEventListener("mousedown", function (ev) {
      if (ev.button === 1 || (ev.button === 0 && ev.target === dom.world)) {
        ev.preventDefault();
        var startX = ev.clientX;
        var startY = ev.clientY;
        var ox = state.view.x;
        var oy = state.view.y;
        function move(e) {
          state.view.x = ox + (e.clientX - startX);
          state.view.y = oy + (e.clientY - startY);
          applyView();
        }
        function up() {
          document.removeEventListener("mousemove", move);
          document.removeEventListener("mouseup", up);
        }
        document.addEventListener("mousemove", move);
        document.addEventListener("mouseup", up);
      }
    });
    dom.canvas.addEventListener("click", function () {
      state.selected = null;
      renderAll();
    });
  }

  // ---- 属性面板 ----

  function renderPanel() {
    dom.panel.innerHTML = "";
    if (!state.selected) {
      dom.panel.appendChild(el("div", { className: "flow-panel-hint" }, "选中节点或连线查看属性"));
      return;
    }
    var node = nodeById(state.selected);
    if (!node) {
      var edge = definition().edges.filter(function (e) { return e.id === state.selected; })[0];
      if (!edge) { dom.panel.appendChild(el("div", { className: "flow-panel-hint" }, "已选中对象已不存在")); return; }
      dom.panel.appendChild(el("h3", null, "连线"));
      dom.panel.appendChild(el("div", { className: "flow-kv" }, edge.source + "." + edge.sourcePort + " → " + edge.target + "." + edge.targetPort));
      var bgLabel = el("label", { className: "flow-field" });
      var bgInput = el("input", { type: "checkbox" });
      bgInput.checked = !!edge.background;
      bgInput.addEventListener("change", function () {
        var def = definition();
        var target = def.edges.filter(function (e) { return e.id === edge.id; })[0];
        if (!target) return;
        if (bgInput.checked) target.background = true;
        else delete target.background;
        markFlowDirty();
        renderAll();
      });
      bgLabel.appendChild(bgInput);
      bgLabel.appendChild(document.createTextNode(" 后台分支（静默执行）"));
      dom.panel.appendChild(bgLabel);
      dom.panel.appendChild(el("button", {
        className: "flow-btn danger",
        onclick: function () {
          var def = definition();
          def.edges = def.edges.filter(function (e) { return e.id !== edge.id; });
          state.selected = null;
          markFlowDirty();
          renderAll();
        },
      }, "删除连线"));
      return;
    }

    var type = state.types[node.type] || { fields: {} };
    dom.panel.appendChild(el("h3", null, type.label || node.type));
    dom.panel.appendChild(el("div", { className: "flow-kv" }, "id: " + node.id));

    var stageLabel = el("label", { className: "flow-field" }, "阶段分组");
    var stageSelect = el("select", { className: "flow-input" });
    var blank = el("option", { value: "" }, "（无）");
    if (!node.stage) blank.selected = true;
    stageSelect.appendChild(blank);
    Object.keys(STAGE_LABELS).forEach(function (key) {
      var opt = el("option", { value: key }, STAGE_LABELS[key]);
      if (node.stage === key) opt.selected = true;
      stageSelect.appendChild(opt);
    });
    stageSelect.addEventListener("change", function () {
      if (stageSelect.value) node.stage = stageSelect.value;
      else delete node.stage;
      markFlowDirty();
      renderAll();
    });
    stageLabel.appendChild(stageSelect);
    dom.panel.appendChild(stageLabel);

    Object.keys(type.fields || {}).forEach(function (fieldName) {
      var field = type.fields[fieldName];
      var value = node.data && node.data[fieldName];
      var label = el("label", { className: "flow-field" }, fieldName);
      var input;
      if (field.enum) {
        input = el("select", { className: "flow-input" });
        field.enum.forEach(function (option) {
          var opt = el("option", { value: option }, option);
          if (option === value) opt.selected = true;
          input.appendChild(opt);
        });
      } else if (field.type === "object" || field.type === "array") {
        input = el("textarea", { className: "flow-input mono", rows: 4 });
        input.value = value === undefined ? "" : JSON.stringify(value, null, 2);
      } else if (field.type === "number") {
        input = el("input", { className: "flow-input", type: "number" });
        input.value = value === undefined ? "" : String(value);
      } else {
        input = el("textarea", { className: "flow-input", rows: fieldName === "prompt" ? 5 : 2 });
        input.value = value === undefined ? "" : String(value);
      }
      input.addEventListener("change", function () {
        node.data = node.data || {};
        var raw = input.value;
        if (field.type === "object" || field.type === "array") {
          if (!raw.trim()) { delete node.data[fieldName]; return; }
          try { node.data[fieldName] = JSON.parse(raw); }
          catch (error) { dom.status.textContent = "JSON 无效：" + error.message; return; }
        } else if (field.type === "number") {
          if (raw === "") delete node.data[fieldName];
          else node.data[fieldName] = Number(raw);
        } else if (raw === "") {
          delete node.data[fieldName];
        } else {
          node.data[fieldName] = raw;
        }
        dom.status.textContent = "";
        markFlowDirty();
        renderAll();
      });
      label.appendChild(input);
      dom.panel.appendChild(label);
    });

    dom.panel.appendChild(el("button", {
      className: "flow-btn danger",
      onclick: function () {
        var def = definition();
        def.nodes = def.nodes.filter(function (n) { return n.id !== node.id; });
        def.edges = def.edges.filter(function (e) { return e.source !== node.id && e.target !== node.id; });
        state.selected = null;
        markFlowDirty();
        renderAll();
      },
    }, "删除节点"));
  }

  // ---- 顶部工具条与左栏 ----

  function renderToolbar() {
    dom.tools.innerHTML = "";
    dom.tools.appendChild(el("span", { className: "flow-tool-label" }, "添加节点："));
    Object.keys(state.types).forEach(function (type) {
      dom.tools.appendChild(el("button", {
        className: "flow-btn small",
        onclick: function () {
          var def = definition();
          var count = def.nodes.filter(function (n) { return n.type === type; }).length + 1;
          var node = {
            id: type + "_" + count,
            type: type,
            position: { x: 120 + count * 30, y: 60 + count * 40 },
            data: {},
          };
          def.nodes.push(node);
          state.selected = node.id;
          markFlowDirty();
          renderAll();
        },
      }, state.types[type].label || type));
    });
    // 「保存 / 运行」是页级主操作，放在表头右槽（buildHeaderActions）。
    dom.tools.appendChild(el("span", { className: "flow-tool-spacer" }));
  }

  // 表头右槽：只放当前流程图名（指示器）；保存 / 运行是常用操作，放在表尾。
  function buildHeaderActions() {
    var box = el("div", { className: "flow-header-actions" }, [
      el("span", { className: "flow-header-name", dataset: { name: "flow-header-name" } }, state.flow && state.flow.name ? state.flow.name : ""),
    ]);
    dom.headerName = box.querySelector(".flow-header-name");
    return box;
  }

  function renderList() {
    dom.list.innerHTML = "";
    dom.list.appendChild(el("button", {
      className: "flow-btn small primary",
      onclick: function () { createFlow(); },
    }, "+ 新建流程图"));
    state.flows.forEach(function (flow) {
      var item = el("div", {
        className: "flow-list-item" + (state.flow && state.flow.id === flow.id ? " active" : ""),
        dataset: { name: "flow-list-item" },
        onclick: function () { openFlow(flow.id); },
      }, [
        el("div", { className: "flow-list-name" }, flow.name || ("流程图 " + flow.id)),
        el("div", { className: "flow-list-desc" }, flow.description || ""),
      ]);
      dom.list.appendChild(item);
    });
  }

  function renderStatus() {
    dom.status.textContent = state.statusText || "";
  }

  // 未保存追踪：任何改动都调这里，表头的「未保存」标记随之更新。
  function markFlowDirty() {
    state.dirty = true;
    syncDirtyBadge();
  }

  function syncDirtyBadge() {
    if (!window.App || !window.App.setViewDirty) return;
    window.App.setViewDirty("flow", !!state.dirty);
  }

  function renderAll() {
    renderToolbar();
    renderList();
    renderCanvas();
    renderPanel();
    renderStatus();
    applyView();
    // 表头里的流程图名随当前编辑对象变化；新建未保存的流程图也算「有未保存内容」
    if (dom.headerName) dom.headerName.textContent = state.flow && state.flow.name ? state.flow.name : "";
    syncDirtyBadge();
  }

  // ---- 数据操作 ----

  function createFlow() {
    state.flow = { id: null, name: "新流程图", description: "", definition: emptyDefinition() };
    state.selected = null;
    state.run = null;
    state.dirty = false;
    renderAll();
  }

  async function openFlow(id) {
    var row = await api("flow.get", { id: id });
    if (!row) {
      // 载入失败时占位对象不应留下脏标记；已有图的未保存编辑保持不动。
      if (state.flow && state.flow.id == null) {
        state.dirty = false;
        syncDirtyBadge();
      }
      state.statusText = "流程图不存在或已被删除";
      renderStatus();
      return;
    }
    state.flow = {
      id: row.id,
      name: row.name,
      description: row.description || "",
      definition: row.definition || emptyDefinition(),
    };
    state.selected = null;
    state.run = null;
    state.statusText = "";
    state.dirty = false;
    renderAll();
  }

  async function saveFlow() {
    if (!state.flow) return;
    var result = await api("flow.save", {
      id: state.flow.id == null ? undefined : state.flow.id,
      name: state.flow.name,
      description: state.flow.description,
      definition: definition(),
    });
    if (!result || !result.ok) {
      state.statusText = "校验未通过：" + ((result && result.violations) || []).join("；");
      renderStatus();
      return;
    }
    state.flow.id = result.flow.id;
    state.dirty = false;
    state.statusText = "已保存";
    await refreshFlows();
    renderAll();
  }

  async function refreshFlows() {
    try { state.flows = await api("flow.list", {}); } catch (_) { state.flows = []; }
  }

  // 运行为流式 RPC：节点事件通过 onEvent 到达，用它给节点上色。
  function runFlow() {
    if (!state.flow || state.flow.id == null) {
      state.statusText = "请先保存再运行";
      renderStatus();
      return;
    }
    state.run = { nodeStatus: {} };
    state.statusText = "运行中…";
    renderAll();
    var inputText = window.prompt("运行输入（JSON，可留空）：", "");
    if (inputText === null) return;
    var input = null;
    if (inputText.trim()) {
      try { input = JSON.parse(inputText); }
      catch (error) { state.statusText = "输入不是合法 JSON：" + error.message; renderStatus(); return; }
    }
    apiStream("flow.run", { flowId: state.flow.id, input: input }, function (evt) {
      if (!evt || !evt.type) return;
      if (evt.type === "flow-node-start") {
        state.run.nodeStatus[evt.nodeId] = "running";
      } else if (evt.type === "flow-node-end") {
        state.run.nodeStatus[evt.nodeId] = evt.status || "succeeded";
      } else if (evt.type === "flow-run-end") {
        state.statusText = evt.status === "succeeded"
          ? "运行成功：" + JSON.stringify(evt.output)
          : "运行失败：" + (evt.error || "未知错误");
      }
      renderCanvas();
      renderStatus();
    }).catch(function (error) {
      state.statusText = "运行失败：" + ((error && error.message) || error);
      renderStatus();
    });
  }

  // ---- 主视图页（main-view 里的一页，见 modals.js App.showView） ----

  function buildPage() {
    dom.list = el("div", { className: "flow-list", dataset: { name: "flow-list" } });
    dom.tools = el("div", { className: "flow-toolbar", dataset: { name: "flow-toolbar" } });
    dom.panel = el("div", { className: "flow-panel", dataset: { name: "flow-panel" } });
    dom.status = el("div", { className: "flow-status", dataset: { name: "flow-status" } });
    dom.edges = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    dom.edges.setAttribute("class", "flow-edges");
    dom.world = el("div", { className: "flow-world" }, [dom.edges]);
    dom.canvas = el("div", { className: "flow-canvas", dataset: { name: "flow-canvas" } }, [dom.world]);

    // 表尾操作条：保存 / 运行（当前流程图这层对象的常用操作）。
    var foot = el("div", { className: "flow-foot", dataset: { name: "flow-foot" } }, [
      el("button", { className: "flow-btn small", dataset: { name: "flow-return-btn" }, onclick: function () { window.App.showView("chat"); } }, "返回聊天"),
      el("span", { className: "flow-tool-spacer" }),
      el("button", { className: "flow-btn", dataset: { name: "flow-save-btn" }, onclick: saveFlow }, "保存"),
      el("button", { className: "flow-btn primary", dataset: { name: "flow-run-btn" }, onclick: runFlow }, "运行"),
    ]);

    window.App.mountSidebarPane("flow", dom.list);
    var body = el("div", { className: "flow-body", dataset: { name: "flow-body" } }, [
      el("div", { className: "flow-main", dataset: { name: "flow-main" } }, [dom.tools, dom.canvas, dom.status]),
      dom.panel,
    ]);

    return el("div", { className: "flow-page", dataset: { view: "flow", name: "flow-page" } }, [body, foot]);
  }

  // 打开流程页：首次进入时拉一次流程图列表并载入第一张，之后只是切视图。
  // 首次进入：优先载入列表里的第一张；一张都没有才新建。
  // 注意：init 时会预置一个 id 为 null 的空 flow 对象，所以判断「有没有载入过」
  // 不能只看 state.flow 是否存在，要看它是否已有 id。
  function openFlowView() {
    if (state.open) return;
    state.open = true;
    refreshFlows().then(function () {
      var current = state.flow;
      var unsavedEdits = state.dirty;
      if (current && current.id != null) { renderAll(); return; }
      if (state.flows.length) return openFlow(state.flows[0].id);
      // 没有任何已保存的流程图：保留用户正在编辑的内容，否则新建一张空的
      if (!current || (unsavedEdits && current)) { renderAll(); return; }
      createFlow();
    });
  }

  async function init() {
    try { state.types = await api("flow.nodeTypes", {}); } catch (_) { state.types = {}; }
    state.flow = { id: null, name: "新流程图", description: "", definition: emptyDefinition() };
    if (!window.App || !window.App.registerView) {
      console.warn("[flow] App.registerView 未就绪，流程页未注册");
      return;
    }
    window.App.registerView("flow", {
      header: buildHeaderActions,
      mount: function (container) {
        dom.page = buildPage();
        container.appendChild(dom.page);
        bindCanvasNavigation(); // 画布节点由 buildPage 建出，导航事件只能在这里绑
        renderAll();
      },
    });
    // 每次切到流程页：首次拉列表并载入第一张；之后只按页面实际尺寸重排画布。
    window.App.refreshViewLayout = function (name) {
      if (name !== "flow" || !dom.page) return;
      if (!state.open) { openFlowView(); return; }
      var rect = dom.canvas.getBoundingClientRect();
      if (state.view.x === 0 && state.view.y === 0) {
        // 首次显示时把内容居中，避免节点挤在左上角
        state.view.x = Math.max(0, Math.round((rect.width - 740) / 2));
        state.view.y = Math.max(0, Math.round((rect.height - 240) / 2));
      }
      applyView();
    };
  }

  window.FlowCanvas = { init: init };
  ready(function () { init().catch(function (error) { console.warn("[flow] init failed:", error); }); });
})();
