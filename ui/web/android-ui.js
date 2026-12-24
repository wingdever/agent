"use strict";
// android-ui: device-link 设备互联页。经 device.call 把 device.* 命令转发到
// 手机，提供连接控制、Provider 配置、UI 树语义操作、文件浏览四个面板。
(function () {
  function ready(fn) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn);
    else fn();
  }

  // children may be a node, a string, or nested arrays of them.
  function appendChildren(parent, children) {
    if (children == null) return;
    if (Array.isArray(children)) { children.forEach(function (c) { appendChildren(parent, c); }); return; }
    parent.appendChild(typeof children === "string" || typeof children === "number"
      ? document.createTextNode(String(children)) : children);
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
      else if (k === "html") e.innerHTML = v;
      else if (k === "onclick") e.addEventListener("click", v);
      else e.setAttribute(k, v);
    }
    if (children != null) appendChildren(e, children);
    return e;
  }

  function call(fn, params) { return window.AgentClient.call(fn, params || {}); }
  function callDevice(fn, params) { return call("device.call", { fn: fn, params: params || {} }); }
  function toast(msg) {
    if (window.App && window.App.toast) window.App.toast(msg);
    else console.log("[android] " + msg);
  }
  function errText(e) { return (e && e.message) || String(e); }

  var S = {
    status: null, info: null, providers: null, ui: null, tab: "overview",
    filePath: "", fileRoot: "app", selectedNode: null, storage: null,
  };

  function panelButton(name, label) {
    return el("button", {
      className: "android-tab" + (S.tab === name ? " active" : ""),
      dataset: { tab: name },
      onclick: function () { S.tab = name; render(); },
    }, label);
  }

  function renderStatusPanel() {
    var st = S.status, info = S.info;
    var connected = !!(st && st.connected);
    var lines = [
      "连接：" + (connected ? "已连接" : "未连接") + (st ? "（" + st.state + "）" : ""),
    ];
    if (connected && info) {
      lines.push("设备平台：" + (info.platform || "—") + " · 协议 " + (info.protocolVersion || "—"));
      lines.push("可用命令：" + ((info.capabilities || []).join(", ") || "—"));
    } else if (info && info.note) {
      lines.push(info.note);
    }
    return el("div", { className: "android-panel-body" }, [
      el("div", { className: "android-status-line" }, lines.join("\n")),
    ]);
  }

  function renderProviderPanel() {
    var list = (S.providers && S.providers.providers) || [];
    var rows = list.map(function (p) {
      return el("div", { className: "android-row" },
        (p.name || "—") + " · " + (p.base_url || "—") + (p.api_key ? " · 已配置 key" : " · 未配置 key"));
    });
    var addBtn = el("button", { className: "primary", onclick: editProvider }, "新增 / 更新 Provider");
    var syncBtn = el("button", { onclick: syncProviders }, "整份同步配置");
    return el("div", { className: "android-panel-body" }, [
      el("div", { className: "android-status-line" }, rows.length ? "" : "设备未配置 provider"),
      rows,
      el("div", { className: "android-actions" }, [addBtn, syncBtn]),
    ]);
  }

  async function editProvider() {
    var name = window.prompt("Provider 名称");
    if (!name) return;
    var baseUrl = window.prompt("base_url（留空不改）", "") || "";
    var apiKey = window.prompt("api_key（留空不改）", "") || "";
    var payload = [{ name: name }];
    if (baseUrl) payload[0].base_url = baseUrl;
    if (apiKey) payload[0].api_key = apiKey;
    try { await callDevice("device.config.providers.upsert", { type: "llm", payload: payload }); toast("已保存"); await loadData(); }
    catch (e) { toast("保存失败：" + errText(e)); }
  }

  async function syncProviders() {
    var mode = window.prompt("同步模式：merge（保留设备已有 key）/ replace（整份覆盖）", "merge");
    if (!mode || (mode !== "merge" && mode !== "replace")) return;
    var local = await call("config.providers.get", { type: "llm" }).catch(function () { return { providers: [] }; });
    try {
      await callDevice("device.config.providers.sync", { type: "llm", providers: local.providers || [], mode: mode });
      toast("已同步"); await loadData();
    } catch (e) { toast("同步失败：" + errText(e)); }
  }

  // UI tree (agent-specs docs/v1/device-link/ui-tree.md): screen = what is
  // shown, named nodes = structure, actions = what each node accepts.
  var ACTION_LABELS = {
    click: "点击", setText: "输入文本", toggle: "切换", select: "选择",
    scroll: "滚动", reveal: "滚入视口", back: "返回",
  };

  function actionLabel(action) {
    if (action.indexOf("nav:") === 0) return "前往 " + action.slice(4);
    return ACTION_LABELS[action] || action;
  }

  function renderTreeNode(node, depth) {
    if (!node) return null;
    var parts = [node.name || node.id];
    if (node.type) parts.push("<" + node.type + ">");
    if (node.text) parts.push(node.text.length > 80 ? node.text.slice(0, 80) + "…" : node.text);
    if (node.desc) parts.push("[" + node.desc + "]");
    if (node.actions && node.actions.length) parts.push("⟶ " + node.actions.join(" "));
    if (node.protected) parts.push("(受保护)");
    if (node.secret) parts.push("(机密)");
    var row = el("div", {
      className: "android-tree-row" + (node.covered || node.offscreen ? " is-dim" : ""),
      title: node.id,
    }, parts.join(" "));
    row.style.paddingLeft = (depth * 14) + "px";
    row.addEventListener("click", function () { showNodeActions(node); });
    var children = (node.children || []).map(function (c) { return renderTreeNode(c, depth + 1); });
    return el("div", {}, [row, children]);
  }

  // Only the actions the device lists for this node; nothing else is offered.
  function showNodeActions(node) {
    S.selectedNode = node;
    var actions = node.actions || [];
    var host = document.getElementById("androidNodeActions");
    if (!host) return;
    host.innerHTML = "";
    host.appendChild(el("span", { className: "android-status-line" }, node.id));
    if (!actions.length) {
      host.appendChild(el("span", { className: "android-status-line" },
        node.protected ? "受保护，不可操作" : node.covered ? "被上层覆盖" : "只读"));
      return;
    }
    actions.forEach(function (a) {
      host.appendChild(el("button", { dataset: { action: a }, onclick: function () { doAct(node.id, a, node); } }, actionLabel(a)));
    });
  }

  async function doAct(nodeId, action, node) {
    var value = null;
    if (action === "setText") value = window.prompt("输入文本", (node && node.text) || "");
    else if (action === "scroll") value = window.prompt("方向（up/down）", "down");
    else if (action === "select") value = window.prompt("选项值", "");
    if (value === null && (action === "setText" || action === "select")) return;
    try {
      var res = await callDevice("device.ui.act", { nodeId: nodeId, action: action, value: value });
      if (res && res.ui) S.ui = { screen: res.screen, ui: res.ui, enabled: true };
      toast(res && res.settled === false ? "已执行，界面仍在变化" : "操作成功"); render();
    } catch (e) { toast("操作失败：" + errText(e)); }
  }

  function renderScreenBar(screen) {
    if (!screen) return null;
    var info = [screen.page, screen.title, screen.busy ? "进行中" : "",
      "层：" + (screen.layers || []).join(" › "), screen.truncated ? "已裁剪" : ""]
      .filter(Boolean).join(" · ");
    var buttons = (screen.actions || []).map(function (a) {
      return el("button", { dataset: { action: a }, onclick: function () { doAct("screen", a); } }, actionLabel(a));
    });
    return el("div", { className: "android-node-actions" }, [el("span", { className: "android-status-line" }, info), buttons]);
  }

  function renderUiPanel() {
    var root = S.ui && S.ui.ui;
    var enabled = !!(S.ui && S.ui.enabled);
    var tree = enabled && root && root.id ? renderTreeNode(root, 0) :
      el("div", { className: "android-status-line" }, enabled ? "未取到 UI 树" : "设备侧未开启 UI 树读取");
    return el("div", { className: "android-panel-body" }, [
      renderScreenBar(S.ui && S.ui.screen),
      el("div", { id: "androidNodeActions", className: "android-node-actions" }),
      el("div", { className: "android-tree" }, [tree]),
    ]);
  }

  function fileIcon(entry) {
    if (entry.isDirectory) return "📁";
    return { text: "📄", image: "🖼", audio: "🎵", video: "🎬", pdf: "📕", binary: "📦" }[entry.mime] || "📄";
  }

  function joinPath(dir, name) { return (dir && dir !== "/" ? dir : "") + "/" + name; }

  var FILE_ROOTS = [
    ["app", "应用内存储"], ["dedicated", "专用目录"], ["managed", "设备目录"], ["db", "数据库（只读）"],
  ];

  async function refreshStorage() {
    try { S.storage = await callDevice("device.storage.status"); }
    catch (e) { S.storage = null; toast("目录状态读取失败：" + errText(e)); }
    render();
  }

  function renderStorageBar() {
    var st = S.storage;
    if (!st) return el("div", { className: "android-storage-bar" }, "目录状态读取中…");
    var parts = [];
    parts.push("应用内：" + (st.app || "—"));
    parts.push("专用目录：" + (st.dedicated && st.dedicated.authorized ? (st.dedicated.name || "已绑定") : "未绑定（去手机端绑定）"));
    var mg = st.managed || {};
    parts.push("设备目录：" + ((mg.entries || []).length) + " 项");
    var bar = el("div", { className: "android-storage-bar" }, parts.join(" · "));
    if (S.fileRoot === "managed" && (mg.entries || []).length) {
      var select = el("select", { className: "android-managed-select", onchange: function (e) {
        callDevice("device.storage.activate", { id: e.target.value }).then(function () {
          S.filePath = ""; refreshStorage(); loadDir("");
        }).catch(function (err) { toast("切换失败：" + errText(err)); });
      } }, mg.entries.map(function (en) {
        var opt = el("option", { value: en.id }, en.name + " (" + en.path + ")");
        if (en.id === mg.activeId) opt.selected = true;
        return opt;
      }));
      bar.appendChild(select);
    }
    return bar;
  }

  function renderFilePanel() {
    var entries = (S.fileEntries && S.fileEntries.entries) || [];
    var readOnly = S.fileRoot === "db";
    var roots = el("div", { className: "android-file-roots" }, FILE_ROOTS.map(function (r) {
      return el("button", {
        className: "android-file-root" + (S.fileRoot === r[0] ? " active" : ""),
        onclick: function () { S.fileRoot = r[0]; refreshStorage().then(function () { loadDir(""); }); },
      }, r[1]);
    }));
    var pathBar = el("div", { className: "android-file-bar" }, [
      el("button", { onclick: goUp }, "上级"),
      el("span", {}, S.fileRoot + ":" + (S.filePath ? "/" + S.filePath : "")),
      readOnly ? null : el("button", { onclick: pickUpload, style: "margin-left:auto" }, "⬆ 上传到当前目录"),
    ]);
    var storageBar = renderStorageBar();
    var list = el("div", { className: "android-file-list" }, entries.map(function (e) {
      return el("button", {
        className: "android-file-item",
        onclick: function () { openEntry(e); },
      }, [fileIcon(e) + " " + e.name, el("span", { className: "android-file-item-actions" },
        e.isDirectory ? null : el("span", {
          className: "android-dl",
          title: "下载到本地",
          onclick: function (ev) { ev.stopPropagation(); downloadFile(joinPath(S.filePath, e.name), e.name); },
        }, "⬇"))]);
    }));
    var children = [roots, storageBar, pathBar, list];
    if (!readOnly) {
      var content = el("textarea", { className: "android-file-content", rows: "8", placeholder: "文本内容（可编辑保存；二进制请用下载）" });
      content.value = S.fileContent || "";
      var saveBtn = el("button", { className: "primary", onclick: function () { saveFile(content.value); } }, "保存文本");
      children.push(content, el("div", { className: "android-actions" }, [saveBtn]));
    } else {
      children.push(el("div", { className: "placeholder-note" }, "数据库只读：可浏览并下载 agent.db，不能在此修改。"));
    }
    children.push(el("div", { className: "android-file-progress" }, S.fileProgress || ""));
    return el("div", { className: "android-panel-body" }, children);
  }

  async function loadDir(path) {
    S.filePath = path || "";
    try {
      S.fileEntries = await callDevice("device.fs.list", { path: S.filePath, root: S.fileRoot });
      S.fileContent = "";
    } catch (e) { toast("列目录失败：" + errText(e)); S.fileEntries = null; }
    render();
  }
  function goUp() {
    var parts = S.filePath.split("/").filter(Boolean);
    parts.pop();
    loadDir("/" + parts.join("/"));
  }
  async function openEntry(entry) {
    if (entry.isDirectory) { loadDir(joinPath(S.filePath, entry.name)); return; }
    if ((entry.mime || "binary") !== "text") {
      toast("二进制文件请用 ⬇ 下载到本地查看"); return;
    }
    var p = joinPath(S.filePath, entry.name);
    try { var res = await callDevice("device.fs.read", { path: p, root: S.fileRoot }); S.fileContent = res.content || ""; render(); }
    catch (e) { toast("读取失败：" + errText(e)); }
  }
  async function saveFile(text) {
    var p = window.prompt("保存到设备（绝对路径）", S.filePath);
    if (!p) return;
    try { await callDevice("device.fs.write", { path: p, content: text, root: S.fileRoot }); toast("已保存"); loadDir(S.filePath); }
    catch (e) { toast("保存失败：" + errText(e)); }
  }

  // ---- 下载：分片读 base64 → Uint8Array → Blob ----
  function b64ToBytes(b64) {
    var bin = atob(b64), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  async function downloadFile(path, name) {
    var CHUNK = 32 * 1024, offset = 0, parts = [];
    try {
      S.fileProgress = "下载中…"; render();
      for (;;) {
        var r = await callDevice("device.fs.readChunk", { path: path, offset: offset, length: CHUNK, root: S.fileRoot });
        parts.push(b64ToBytes(r.chunk));
        offset += r.size;
        S.fileProgress = "已下载 " + offset + " 字节"; render();
        if (r.eof) break;
      }
      var blob = new Blob(parts, { type: "application/octet-stream" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url; a.download = name; document.body.appendChild(a); a.click();
      document.body.removeChild(a); setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      S.fileProgress = "下载完成：" + name; toast("下载完成");
    } catch (e) { S.fileProgress = "下载失败：" + errText(e); toast("下载失败：" + errText(e)); }
    render();
  }

  // ---- 上传：本地文件 → 分片 base64 → writeChunk ----
  function pickUpload() {
    var input = document.createElement("input");
    input.type = "file";
    input.style.display = "none";
    input.addEventListener("change", function () {
      if (input.files && input.files[0]) uploadFile(input.files[0]);
      document.body.removeChild(input);
    });
    document.body.appendChild(input);
    input.click();
  }
  async function uploadFile(file) {
    var CHUNK = 32 * 1024, buf = await file.arrayBuffer(), bytes = new Uint8Array(buf);
    var path = joinPath(S.filePath, file.name), offset = 0;
    try {
      S.fileProgress = "上传中…"; render();
      while (offset < bytes.length) {
        var slice = bytes.subarray(offset, Math.min(offset + CHUNK, bytes.length));
        var bin = "";
        for (var j = 0; j < slice.length; j++) bin += String.fromCharCode(slice[j]);
        var b64 = btoa(bin);
        await callDevice("device.fs.writeChunk", { path: path, offset: offset, chunk: b64, total: bytes.length, root: S.fileRoot });
        offset += slice.length;
        S.fileProgress = "已上传 " + offset + " / " + bytes.length + " 字节"; render();
      }
      S.fileProgress = "上传完成：" + file.name; toast("上传完成"); loadDir(S.filePath);
    } catch (e) { S.fileProgress = "上传失败：" + errText(e); toast("上传失败：" + errText(e)); render(); }
  }

  function render() {
    var body = document.getElementById("androidBody");
    if (!body) return;
    var connected = !!(S.status && S.status.connected);
    body.innerHTML = "";
    body.appendChild(el("div", { className: "android-tabs" }, [
      panelButton("overview", "概览"),
      panelButton("providers", "Provider"),
      panelButton("ui", "UI 树"),
      panelButton("files", "文件"),
    ]));
    if (!connected) {
      body.appendChild(el("div", { className: "android-panel-body empty-hint" },
        "未连接设备。点侧栏「连接 USB」后查看设备数据。"));
      return;
    }
    var panel = S.tab === "providers" ? renderProviderPanel()
      : S.tab === "ui" ? renderUiPanel()
      : S.tab === "files" ? renderFilePanel()
      : renderStatusPanel();
    body.appendChild(panel);
  }

  function syncButtons(connected) {
    if (!window.App || !window.App.mountAndroidSidebarPage) return;
    var action = connected
      ? el("button", {
          className: "think-switch active",
          dataset: { name: "android-disconnect" },
          onclick: function () { doDisconnect().catch(function () {}); },
        }, "断开")
      : el("button", {
          className: "think-switch",
          dataset: { name: "android-connect" },
          onclick: function () { doConnect().catch(function () {}); },
        }, "连接 USB");
    var statusText = connected
      ? "已连接" + (S.status && S.status.state ? " · " + S.status.state : "")
      : "未连接";
    window.App.mountAndroidSidebarPage("wired", el("div", { className: "android-sidebar-content" }, [
      action,
      el("div", { className: "android-sidebar-row" }, [
        el("span", { className: "android-sidebar-status", title: statusText }, statusText),
        el("button", {
          className: "android-sidebar-refresh",
          dataset: { name: "android-refresh" },
          title: "重新拉取设备数据",
          onclick: function () { refresh().catch(function () {}); },
        }, "刷新"),
      ]),
    ]));
  }

  async function loadData() {
    var connected = !!(S.status && S.status.connected);
    syncButtons(connected);
    if (connected) {
      function load(fn, params, field) {
        return callDevice(fn, params).then(function (r) { S[field] = r; })
          .catch(function (e) { S[field] = null; toast("读取" + field + "失败：" + errText(e)); });
      }
      await Promise.all([
        load("device.info", {}, "info"),
        load("device.config.providers.get", { type: "llm" }, "providers"),
        load("device.ui.tree", {}, "ui"),
        load("device.storage.status", {}, "storage"),
        load("device.fs.list", { path: S.filePath, root: S.fileRoot }, "fileEntries"),
      ]);
    }
    render();
  }

  async function refresh() {
    var body = document.getElementById("androidBody");
    if (body) body.innerHTML = "";
    try { S.status = await call("device.status"); }
    catch (e) { S.status = { connected: false }; toast("状态读取失败：" + errText(e)); }
    await loadData();
  }

  async function doConnect() {
    toast("正在连接设备…");
    try { await call("device.connect"); await refresh(); toast("设备已连接"); }
    catch (e) { toast("连接失败：" + errText(e)); await refresh().catch(function () {}); }
  }
  async function doDisconnect() {
    try { await call("device.disconnect"); await refresh(); toast("设备已断开"); }
    catch (e) { toast("断开失败：" + errText(e)); }
  }

  var ANDROID_PAGES = [
    { name: "wired", title: "USB连接" },
    { name: "remote", title: "远程访问" },
  ];
  var androidPage = "wired";
  var sidebarBuilt = false;

  function showAndroidPage(name) {
    androidPage = name;
    var page = document.getElementById("androidPage");
    if (page) {
      Array.prototype.forEach.call(page.querySelectorAll(".android-subpage"), function (node) {
        node.hidden = node.getAttribute("data-android-page") !== name;
      });
    }
    var tabs = document.querySelector(".android-tabs-host .meta-tabs");
    if (tabs) {
      Array.prototype.forEach.call(tabs.querySelectorAll(".meta-page-btn"), function (node) {
        node.classList.toggle("active", node.getAttribute("data-name") === name);
      });
    }
    if (window.App && window.App.showAndroidSidebarPage) window.App.showAndroidSidebarPage(name);
  }

  function ensureAndroidSidebar() {
    if (sidebarBuilt || !window.App.mountAndroidSidebarTabs) return;
    sidebarBuilt = true;
    var tabs = el("div", { className: "meta-tabs", dataset: { name: "android-tabs" } }, ANDROID_PAGES.map(function (p) {
      return el("button", {
        className: "meta-page-btn",
        dataset: { name: p.name },
        onclick: function () { showAndroidPage(p.name); },
      }, p.title);
    }));
    window.App.mountAndroidSidebarTabs(tabs);
    showAndroidPage(androidPage);
  }

  ready(function () {
    if (window.App && window.App.registerView) window.App.registerView("android", { title: "设备" });
    window.App.androidUI = {
      onViewChange: function (name) {
        if (name !== "android") return;
        ensureAndroidSidebar();
        showAndroidPage(androidPage);
        if (androidPage === "wired") refresh().catch(function () {});
      },
    };
  });
})();
