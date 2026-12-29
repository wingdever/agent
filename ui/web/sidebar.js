"use strict";
// M0 重构：原 app.js 闭包内「工作区 / 会话树 / 回收站 / 搜索」区块（行 250–496）。
// 抽为独立 <script>，向 window.App 挂载。原闭包内 var 提升为 App.xxx，跨域调用走 App.fn(...)。
// DOM 根引用（treeList/deletedList 等）在 initSidebar() 内取（DOMContentLoaded 阶段）。
//
// 归属：工作区列表渲染、按 agent → workspace → 会话分组、新建/改名/删除、回收站、会话名搜索过滤。

(function () {
  var App = (window.App = window.App || {});

  // 会话模式由 currentSessionId 派生：无选中 -> bare（不落库），选中 -> persisted。
  App.getSessionMode = function getSessionMode() { return App.currentSessionId ? "persisted" : "bare"; };
  App.isBare = function isBare() { return App.getSessionMode() === "bare"; };

  // 过滤范围：会话名 + 分组名 + 工作区路径。
  // 过滤后整棵树没有任何可见会话时，显示一条空态，而不是留一片空白。
  function applySessionFilter(q) {
    var query = (q || "").toLowerCase();
    var anyShown = false;
    document.querySelectorAll(".workspace-item").forEach(function (wsNode) {
      var wsLabel = wsNode.querySelector(".workspace-name-label");
      var wsName = wsLabel ? (wsLabel.textContent + " " + (wsLabel.querySelector(".workspace-path-tip") || {}).textContent).toLowerCase() : "";
      var wsMatch = !!query && wsName.indexOf(query) !== -1;
      var shownInWs = 0;
      wsNode.querySelectorAll(".session-item").forEach(function (n) {
        if (n.classList.contains("deleted")) return;
        var label = n.querySelector(".session-name-label");
        var name = label ? label.textContent.toLowerCase() : "";
        var match = !query || wsMatch || name.indexOf(query) !== -1;
        n.style.display = match ? "" : "none";
        if (match) shownInWs += 1;
      });
      // 工作区下没有可见会话时整块收起（原本就没有会话的工作区在过滤时同样收起）
      var hasSessions = wsNode.querySelectorAll(".session-item:not(.deleted)").length > 0;
      var hideWs = !!query && shownInWs === 0 && (hasSessions || !wsMatch);
      wsNode.style.display = hideWs ? "none" : "";
      if (shownInWs > 0) anyShown = true;
    });
    document.querySelectorAll(".agent-group").forEach(function (group) {
      var visible = group.querySelectorAll('.workspace-item:not([style*="display: none"])').length > 0;
      group.style.display = visible ? "" : "none";
    });

    var treeList = document.querySelector(".workspace-session-tree-list");
    if (!treeList) return;
    var emptyEl = treeList.querySelector("[data-name='session-filter-empty']");
    var needEmpty = !!query && !anyShown;
    if (needEmpty && !emptyEl) {
      emptyEl = document.createElement("div");
      emptyEl.className = "empty-hint";
      emptyEl.setAttribute("data-name", "session-filter-empty");
      treeList.appendChild(emptyEl);
    }
    if (emptyEl) {
      if (needEmpty) emptyEl.textContent = "没有匹配「" + q + "」的会话或工作区";
      else if (emptyEl.parentNode) emptyEl.parentNode.removeChild(emptyEl);
    }
  }
  App.applySessionFilter = applySessionFilter;

  App.loadDeletedSessions = async function loadDeletedSessions(container) {
    container.innerHTML = "";
    try {
      var list = await window.AgentClient.call("session.list", { includeDeleted: true });
      var deleted = (list || []).filter(function (s) { return s.deleted_at != null; });
      if (!deleted.length) { container.innerHTML = '<div class="empty-hint">回收站为空</div>'; return; }
      deleted.forEach(function (s) { renderDeletedSession(s, container); });
    } catch (e) {
      container.innerHTML = '<div class="empty-hint">回收站加载失败</div>';
      if (App.reportError) App.reportError("加载回收站失败", e);
    }
  };

  function renderDeletedSession(sess, container) {
    var node = document.createElement("div");
    node.className = "session-item deleted";
    node.setAttribute("data-name", "session-item");
    node.setAttribute("data-id", String(sess.id));
    var label = document.createElement("span");
    label.className = "session-name-label";
    label.textContent = sess.name || ("会话 " + sess.id);
    var restoreBtn = document.createElement("button");
    restoreBtn.className = "restore-session-btn";
    restoreBtn.textContent = "恢复";
    var purgeBtn = document.createElement("button");
    purgeBtn.className = "purge-session-btn";
    purgeBtn.textContent = "彻底删除";
    node.appendChild(label); node.appendChild(restoreBtn); node.appendChild(purgeBtn);
    restoreBtn.addEventListener("click", async function () {
      try {
        await window.AgentClient.call("session.restore", { payload: { id: sess.id } });
        if (node.parentNode) node.parentNode.removeChild(node);
        await App.loadWorkspaces(); // 恢复后回到所属工作区的会话列表
        if (App.toast) App.toast("会话已恢复");
      } catch (e) { if (App.reportError) App.reportError("恢复会话失败", e); }
    });
    purgeBtn.addEventListener("click", async function () {
      if (!(await App.uiConfirm("彻底删除该会话？不可恢复"))) return;
      try {
        await window.AgentClient.call("session.delete", { payload: { id: sess.id, hard: true } });
        if (node.parentNode) node.parentNode.removeChild(node);
      } catch (e) { if (App.reportError) App.reportError("彻底删除失败", e); }
    });
    container.appendChild(node);
  }

  // 行内「⋯」菜单由 state.js 的 App.buildRowMenu 提供（模型页等共用）。
  function buildRowMenu(items) { return App.buildRowMenu(items); }

  // 工作区的完整位置：后端 workspace.list 给出 absolute_path（folder_path 可能是相对路径，
  // 如 "Downloads"）；老数据没有该字段时退回 folder_path。
  function workspacePath(ws) {
    return ws.absolute_path || ws.folder_path || "";
  }

  // 展示用路径：家目录前缀简写成 ~（/home/<user>/x -> ~/x），其余部分原样。
  function humanizePath(p) {
    var text = String(p || "");
    var m = text.match(/^\/(?:home|Users)\/[^/]+(?=\/|$)/);
    if (m) return "~" + text.slice(m[0].length);
    if (/^\/root(?=\/|$)/.test(text)) return "~" + text.slice(5);
    return text;
  }

  function samePath(a, b) {
    var x = humanizePath(a).replace(/\/+$/, "");
    var y = humanizePath(b).replace(/\/+$/, "");
    return !!x && x === y;
  }

  // 目录末段名：优先从完整路径取最后一段，取不到再退回 folder_name。
  function workspaceBaseName(ws) {
    function base(p) {
      var parts = String(p || "").split("/").filter(function (x) { return x && x !== "."; });
      return parts.length ? parts[parts.length - 1] : "";
    }
    return base(workspacePath(ws)) || ws.folder_name || "（未命名）";
  }

  // 会话的智能预设 id：空串表示主智能。
  function sessionAgentId(sess) {
    var preset = App.getSessionAgent ? App.getSessionAgent(sess.id) : null;
    return preset && preset.id ? String(preset.id) : "";
  }

  function renderWorkspace(ws, treeList, opts) {
    opts = opts || {};
    var agentId = opts.agentId || "";
    var flattened = opts.flattened === true;
    var node = document.createElement("div");
    node.className = "workspace-item";
    node.setAttribute("data-name", "workspace-item");
    node.setAttribute("data-id", String(ws.id));
    node.setAttribute("data-agent-id", agentId);
    node.setAttribute("data-flattened", flattened ? "1" : "0");

    var header = document.createElement("div");
    header.className = "workspace-header";
    header.setAttribute("data-name", "workspace-header");

    // 名称与提示条拆成两层：外层截断长名称，内层承载悬停路径条。
    // （不能把提示条放进一个 overflow:hidden 的节点里，否则溢出部分会被裁掉。）
    var label = document.createElement("span");
    label.className = "workspace-name-label";
    label.setAttribute("data-name", "workspace-name-label");
    var labelText = document.createElement("span");
    labelText.className = "workspace-name-text";
    labelText.setAttribute("data-name", "workspace-name-text");
    labelText.textContent = flattened ? (opts.agentName || "主智能") : workspaceBaseName(ws);
    var pathTip = document.createElement("span");
    pathTip.className = "workspace-path-tip";
    pathTip.setAttribute("data-name", "workspace-path-tip");
    pathTip.textContent = humanizePath(workspacePath(ws)) || workspaceBaseName(ws);
    label.appendChild(labelText);
    label.appendChild(pathTip);

    var addBtn = document.createElement("button");
    addBtn.className = "add-session-btn";
    addBtn.setAttribute("data-name", "add-session-btn");
    addBtn.textContent = "+ 会话";

    var delBtn = buildRowMenu([
      { label: "删除工作区…", danger: true, onClick: function () { App.deleteWorkspace(ws.id, node); } },
    ]);
    delBtn.setAttribute("data-name", "workspace-menu-btn");

    header.appendChild(label);
    header.appendChild(addBtn);
    header.appendChild(delBtn);

    var sessionList = document.createElement("div");
    sessionList.className = "session-list";
    sessionList.setAttribute("data-name", "session-list");

    node.appendChild(header);
    node.appendChild(sessionList);
    treeList.appendChild(node);

    // 分组内新建会话直接采用该分组的智能预设，不弹命名与预设选择器。
    addBtn.addEventListener("click", async function () {
      var preset = agentId ? { id: agentId, name: opts.agentName || agentId } : null;
      await App.addSession(ws.id, sessionList, "新会话", preset, "research");
    });

    return App.loadSessions(ws.id, sessionList, agentId);
  }
  App.renderWorkspace = renderWorkspace;

  function renderAgentGroup(agentId, agentName, workspaces, treeList) {
    var group = document.createElement("div");
    group.className = "agent-group";
    group.setAttribute("data-name", "agent-group");
    group.setAttribute("data-agent-id", agentId);
    var header = document.createElement("div");
    header.className = "agent-group-header";
    header.setAttribute("data-name", "agent-group-header");
    header.textContent = agentName;
    group.appendChild(header);
    treeList.appendChild(group);
    return Promise.all(workspaces.map(function (ws) {
      return renderWorkspace(ws, group, { agentId: agentId, agentName: agentName, flattened: false });
    }));
  }

  // 会话列表按 agent → workspace → 会话三层组织。
  // agent 与 workspace 唯一绑定（该 agent 只用这一个工作区，且该工作区只有该 agent 的会话）
  // 时合并成一组，直接以 agent 名作组标题，悬停显示工作区路径。
  App.loadWorkspaces = async function loadWorkspaces() {
    try {
      var results = await Promise.all([
        window.AgentClient.call("workspace.list", {}),
        window.AgentClient.call("agent.list", {}),
        window.AgentClient.call("session.list", {}),
      ]);
      var workspaces = results[0] || [];
      var agentData = results[1] || {};
      var mainProfile = agentData.main || null;
      var agents = agentData.agents || [];
      var sessions = results[2] || [];
      App.workspaceList = workspaces;
      App.agentProfiles = agents;
      App.mainAgentProfile = mainProfile;
      App.sessionListCache = {};
      workspaces.forEach(function (ws) { App.sessionListCache[ws.id] = []; });
      sessions.forEach(function (s) {
        if (App.sessionListCache[s.workspace_id]) App.sessionListCache[s.workspace_id].push(s);
      });

      var byWorkspaceId = {};
      workspaces.forEach(function (ws) { byWorkspaceId[String(ws.id)] = ws; });
      var wsAgentMap = {};
      var agentWsMap = {};
      sessions.forEach(function (s) {
        var aid = sessionAgentId(s);
        var wid = String(s.workspace_id);
        (wsAgentMap[wid] = wsAgentMap[wid] || {})[aid] = true;
        (agentWsMap[aid] = agentWsMap[aid] || {})[wid] = true;
      });
      // 没有会话的工作区仍挂在「主智能」下，便于新建会话。
      workspaces.forEach(function (ws) {
        var wid = String(ws.id);
        if (!wsAgentMap[wid]) {
          ((wsAgentMap[wid] = {}))[""] = true;
          ((agentWsMap[""] = agentWsMap[""] || {}))[wid] = true;
        }
      });

      var agentOrder = [{ id: "", name: (mainProfile && mainProfile.name) || "主智能" }];
      agents.forEach(function (a) { agentOrder.push({ id: String(a.id), name: a.name || a.id }); });
      Object.keys(agentWsMap).forEach(function (aid) {
        if (!agentOrder.some(function (a) { return a.id === aid; })) agentOrder.push({ id: aid, name: aid });
      });

      var treeList = document.querySelector(".workspace-session-tree-list");
      if (!treeList) return;
      treeList.innerHTML = "";
      var renders = [];
      agentOrder.forEach(function (a) {
        var wsIds = Object.keys(agentWsMap[a.id] || {});
        if (!wsIds.length) return;
        var agentWs = wsIds.map(function (id) { return byWorkspaceId[id]; }).filter(Boolean);
        agentWs.sort(function (x, y) { return workspaces.indexOf(x) - workspaces.indexOf(y); });
        if (!agentWs.length) return;
        var uniqueBinding = wsIds.length === 1 && Object.keys(wsAgentMap[wsIds[0]] || {}).length === 1;
        if (uniqueBinding) {
          renders.push(renderWorkspace(agentWs[0], treeList, {
            agentId: a.id, agentName: a.name, flattened: true,
          }));
        } else {
          renders.push(renderAgentGroup(a.id, a.name, agentWs, treeList));
        }
      });
      await Promise.all(renders);
    } catch (e) {
      console.error("load workspaces failed:", e);
      if (App.reportError) App.reportError("加载工作区失败", e);
    }
  };

  App.addWorkspace = async function addWorkspace(folderPath) {
    if (!folderPath) return;
    var idx = folderPath.lastIndexOf("/"); if (idx === -1) idx = folderPath.lastIndexOf(String.fromCharCode(92)); var name = idx >= 0 ? folderPath.slice(idx + 1) : folderPath;
    try {
      var ws = await window.AgentClient.call("workspace.create", {
        payload: { folder_path: folderPath, folder_name: name },
      });
      await App.loadWorkspaces();
      return ws;
    } catch (e) {
      console.error("add workspace failed:", e);
      if (App.reportError) App.reportError("添加工作区失败", e);
    }
  };

  function findSessionList(wsId, agentId) {
    var items = document.querySelectorAll(".workspace-item");
    for (var i = 0; i < items.length; i++) {
      if (String(items[i].getAttribute("data-id")) !== String(wsId)) continue;
      if (agentId !== undefined && String(items[i].getAttribute("data-agent-id") || "") !== String(agentId || "")) continue;
      return items[i].querySelector(".session-list");
    }
    return null;
  }
  App.findSessionList = findSessionList;

  App.ensureDefaultWorkspace = async function ensureDefaultWorkspace() {
    var list = await window.AgentClient.call("workspace.list", {});
    if (list && list.length) return list[0];
    var ws = await window.AgentClient.call("workspace.create", { payload: { folder_path: ".", folder_name: "默认工作区" } });
    await App.loadWorkspaces();
    return ws;
  };

  function renderSession(sess, workspaceId, container) {
    var node = document.createElement("div");
    node.className = "session-item";
    node.setAttribute("data-name", "session-item");
    node.setAttribute("data-id", String(sess.id));

    var label = document.createElement("span");
    label.className = "session-name-label";
    label.setAttribute("data-name", "session-name-label");
    label.textContent = sess.name || ("会话 " + sess.id);

    var menuBtn = buildRowMenu([
      { label: "重命名…", onClick: function () { App.renameSession(sess.id, label); } },
      { label: "删除会话…", danger: true, onClick: function () { App.deleteSession(sess.id, node); } },
    ]);
    menuBtn.setAttribute("data-name", "session-menu-btn");

    node.appendChild(label);
    node.appendChild(menuBtn);
    if (container) container.appendChild(node);
    node.addEventListener("click", function (e) {
      if (e.target.closest("button")) return;
      App.selectSession(sess, node);
    });
    return node;
  }
  App.renderSession = renderSession;

  function renderSessionRows(rows, workspaceId, agentId, container) {
    var shown = agentId !== undefined
      ? rows.filter(function (s) { return sessionAgentId(s) === String(agentId); })
      : rows;
    container.innerHTML = "";
    shown.forEach(function (s) { renderSession(s, workspaceId, container); });
  }

  App.loadSessions = async function loadSessions(workspaceId, container, agentId) {
    try {
      var list = await window.AgentClient.call("session.list", { workspace_id: workspaceId });
      App.sessionListCache = App.sessionListCache || {};
      App.sessionListCache[workspaceId] = list || [];
      renderSessionRows(list || [], workspaceId, agentId, container);
    } catch (e) {
      console.error("load sessions failed:", e);
      if (App.reportError) App.reportError("加载会话失败", e);
    }
  };

  function refreshGroupLists() {
    document.querySelectorAll(".workspace-item[data-id]").forEach(function (item) {
      var list = item.querySelector(".session-list");
      if (!list) return;
      var wsId = item.getAttribute("data-id");
      var agentId = item.getAttribute("data-agent-id") || "";
      var rows = (App.sessionListCache || {})[wsId] || [];
      renderSessionRows(rows, wsId, agentId, list);
    });
  }

  App.applySessionUpsert = function applySessionUpsert(session) {
    if (!session || session.id == null) return;
    var wsId = session.workspace_id;
    App.sessionListCache = App.sessionListCache || {};
    if (!App.sessionListCache[wsId]) return; // baseline not loaded yet
    var rows = App.sessionListCache[wsId].filter(function (r) {
      return String(r.id) !== String(session.id);
    });
    if (session.deleted_at == null && session.discarded_at == null) rows.push(session);
    rows.sort(function (a, b) {
      return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
    });
    App.sessionListCache[wsId] = rows;
    refreshGroupLists();
  };

  App.addSession = async function addSession(workspaceId, container, name, preset, activity) {
    if (!name) return;
    try {
      var sess = await window.AgentClient.call("session.create", { payload: { workspace_id: workspaceId, name: name, activity: activity || "research" } });
      if (preset && preset.id) App.setSessionAgent(sess.id, preset.id, preset.name);
      // 按新的 agent/workspace 绑定重建分组，避免重复会话行
      await App.loadWorkspaces();
      var node = document.querySelector('.session-item[data-id="' + sess.id + '"]');
      App.selectSession(sess, node);
    } catch (e) {
      console.error("add session failed:", e);
      if (App.reportError) App.reportError("新建会话失败", e);
    }
  };

  App.renameSession = async function renameSession(sessionId, label) {
    var name = await App.uiPrompt("重命名会话", label.textContent);
    if (!name) return;
    try {
      var sess = await window.AgentClient.call("session.update", { payload: { id: sessionId, name: name } });
      label.textContent = (sess && sess.name) || name;
      refreshGroupLists();
    } catch (e) {
      console.error("rename session failed:", e);
      if (App.reportError) App.reportError("重命名失败", e);
    }
  };

  App.deleteSession = async function deleteSession(sessionId, node) {
    if (!(await App.uiConfirm("删除该会话？"))) return;
    try {
      await window.AgentClient.call("session.delete", { payload: { id: sessionId } });
      await App.loadWorkspaces();
      // 软删除：可到回收站恢复，告诉用户一句，避免以为丢数据
      if (App.toast) App.toast("会话已移入回收站（🗑 可恢复）");
    } catch (e) {
      console.error("delete session failed:", e);
      if (App.reportError) App.reportError("删除会话失败", e);
    }
  };

  App.deleteWorkspace = async function deleteWorkspace(workspaceId, node) {
    if (!(await App.uiConfirm("删除该工作区及其下所有会话？"))) return;
    try {
      await window.AgentClient.call("workspace.delete", { payload: { id: workspaceId } });
      await App.loadWorkspaces();
      if (App.toast) App.toast("工作区已删除");
    } catch (e) {
      console.error("delete workspace failed:", e);
      if (App.reportError) App.reportError("删除工作区失败", e);
    }
  };

  // ---------- 绑定（DOMContentLoaded 内调用） ----------
  App.initSidebar = function initSidebar() {
    var addWsBtn = document.querySelector(".add-workspace-btn");
    var searchBtn = document.querySelector(".search-btn");
    var searchInput = document.querySelector(".search-input");
    var trashBtn = document.querySelector(".trash-btn");
    var deletedList = document.querySelector(".deleted-sessions-list");

    if (searchBtn && searchInput) {
      searchBtn.addEventListener("click", function () {
        searchInput.hidden = !searchInput.hidden;
        if (!searchInput.hidden) searchInput.focus();
        else { searchInput.value = ""; applySessionFilter(""); }
      });
      searchInput.addEventListener("input", function () { applySessionFilter(searchInput.value.trim().toLowerCase()); });
    }

    if (trashBtn && deletedList) {
      trashBtn.addEventListener("click", function () {
        var showing = !deletedList.hidden;
        deletedList.hidden = showing;
        if (!showing) App.loadDeletedSessions(deletedList);
      });
    }

    if (addWsBtn) {
      addWsBtn.addEventListener("click", async function () {
        var folder = await window.AgentClient.selectFolder();
        if (folder) await App.addWorkspace(folder);
      });
    }

    var newSessionBtn = document.querySelector(".new-session-button");
    if (newSessionBtn) {
      newSessionBtn.addEventListener("click", async function () {
        await new Promise(function (resolve) {
          App.openActivityMenu(function (a) { App.selectedInitialActivity = a; resolve(); });
        });
        var preset = await new Promise(function (resolve) { App.openAgentPicker(resolve); });
        try {
          var ws = await App.ensureDefaultWorkspace();
          await App.addSession(ws.id, null, "新会话", preset, App.selectedInitialActivity);
          App.showView("chat"); // 新建会话是聊天页的动作，右栏其它页面切回聊天
        } catch (e) { console.error("new session failed:", e); }
      });
    }
  };
})();
