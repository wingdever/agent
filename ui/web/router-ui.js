"use strict";

// route-page: router 域的治理视图。human 与 agent 共用一份 Task/Assignment/Report，
// router_holder 决定 agent 治理会话是否收发消息。有进行中工作时轮询刷新，
// 全部收尾后停止；派工、接管与验收后立即刷新。

(function () {
  var App = (window.App = window.App || {});

  App.initRouterUI = function initRouterUI() {
    var root = document.getElementById("routePage");
    var titleEl = document.getElementById("routePageTitle");
    var holderEl = document.getElementById("routeHolder");
    var holderBtn = document.getElementById("routeHolderBtn");
    var boundSessionEl = document.getElementById("routeBoundSession");
    var bindSessionBtn = document.getElementById("routeBindSessionBtn");
    var noticeEl = document.getElementById("routePauseNotice");
    var bridgePanelEl = document.getElementById("routeBridgePanel");
    var bridgeListEl = document.getElementById("routeBridgeList");
    var bridgeWorkspaceEl = document.getElementById("routeBridgeWorkspace");
    var bridgeCreateBtn = document.getElementById("routeBridgeCreate");
    var workerListEl = document.getElementById("routeWorkerList");
    var workerHeadEl = root && root.querySelector(".route-worker-head");
    var refreshWorkersBtn = document.getElementById("routeRefreshWorkers");
    var workerSelectEl = document.getElementById("routeWorkerSelect");
    var form = document.getElementById("routeDispatchForm");
    var descriptionEl = document.getElementById("routeDescription");
    var promptEl = document.getElementById("routePrompt");
    var cwdEl = document.getElementById("routeCwd");
    var cwdMachineEl = document.getElementById("routeCwdMachine");
    var listEl = document.getElementById("routeTaskList");
    var chatWorkerEl = document.getElementById("routeChatWorker");
    var chatOpenBtn = document.getElementById("routeChatOpen");
    var chatCloseBtn = document.getElementById("routeChatClose");
    var chatLogEl = document.getElementById("routeChatLog");
    var chatForm = document.getElementById("routeChatForm");
    var chatInputEl = document.getElementById("routeChatInput");
    var chatSendBtn = chatForm && chatForm.querySelector(".route-chat-send");

    if (!root || !listEl || !form) {
      App.routerUI = { onViewChange: function () {}, refresh: function () {} };
      return;
    }

    // Bridge 与 worker 目录属于路由页侧栏，主区只留治理、派工、Task 与对话。
    if (App.mountSidebarPane && bridgePanelEl && workerHeadEl && workerListEl) {
      var sidebarHost = document.createElement("div");
      sidebarHost.className = "router-sidebar";
      sidebarHost.setAttribute("data-name", "router-sidebar");
      sidebarHost.appendChild(bridgePanelEl);
      sidebarHost.appendChild(workerHeadEl);
      sidebarHost.appendChild(workerListEl);
      App.mountSidebarPane("router", sidebarHost);
    }

    var state = {
      area: null, workers: [], tasks: [], progress: {}, refreshing: false,
      timer: null, expanded: {}, stream: null, streamCancel: null,
      chatSessionId: null, chatMessages: [], workspaces: [], bridgeError: null,
    };

    function el(tag, cls, text, name) {
      var node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      if (name) node.setAttribute("data-name", name);
      return node;
    }

    function call(name, params) {
      return window.AgentClient.call(name, params || {});
    }

    // The worker's endpoint tells whether its bridge is local. The cwd machine
    // selector follows that by default, and the user can override it.
    function workerMachine(worker) {
      var endpoint = worker && worker.endpoint;
      try {
        var host = new URL(endpoint).hostname.replace(/^\[|\]$/g, "");
        return ["127.0.0.1", "localhost", "::1"].indexOf(host) >= 0 ? "host" : "remote";
      } catch (_) { return "host"; }
    }

    function syncCwdMachine() {
      if (!cwdMachineEl) return;
      var worker = state.workers.filter(function (item) { return item.id === workerSelectEl.value; })[0];
      if (worker) cwdMachineEl.value = workerMachine(worker);
    }

    function workerOnline(workerId) {
      var worker = state.workers.filter(function (item) { return item.id === workerId; })[0];
      return !!(worker && worker.bridge && worker.bridge.online);
    }

    function startCommand(worker) {
      return "node services/worker-bridge/cli.js --worker codebuddy";
    }

    // Offline workers cannot take dispatches or chat sessions. Keep controls
    // usable while the worker catalog is still empty.
    function syncWorkerAvailability() {
      var dispatchBtn = form.querySelector(".route-dispatch-btn");
      var hasWorkers = state.workers.length > 0;
      if (dispatchBtn) dispatchBtn.disabled = hasWorkers && !workerOnline(workerSelectEl.value);
      if (chatOpenBtn && !state.chatSessionId) {
        chatOpenBtn.disabled = hasWorkers && !workerOnline(chatWorkerEl && chatWorkerEl.value);
      }
    }

    function anyActiveAssignments() {
      return state.tasks.some(function (row) { return groupOf(row) === "working"; });
    }

    function renderBridgePanel() {
      if (!bridgeListEl) return;
      bridgeListEl.innerHTML = "";
      var online = state.workers.some(function (worker) { return worker.bridge && worker.bridge.online; });
      var row = el("div", "route-bridge-row", null, "route-bridge-row");
      row.appendChild(el("span", "route-bridge-name", "CodeBuddy 网桥", "route-bridge-name"));
      row.appendChild(el("span", "route-worker-status" + (online ? " online" : " offline"), online ? "在线" : "离线", "route-bridge-status"));

      var startBtn = el("button", "route-bridge-start", "启动", "route-bridge-start");
      startBtn.type = "button";
      startBtn.disabled = online;
      startBtn.addEventListener("click", startBridge);
      row.appendChild(startBtn);

      var active = anyActiveAssignments();
      var stopBtn = el("button", "route-bridge-stop", "停止", "route-bridge-stop");
      stopBtn.type = "button";
      stopBtn.disabled = !online || active;
      stopBtn.title = active ? "有进行中的任务，请先取消" : "";
      stopBtn.addEventListener("click", stopBridge);
      row.appendChild(stopBtn);
      bridgeListEl.appendChild(row);

      if (state.bridgeError) {
        var line = el("div", "route-bridge-hint", state.bridgeError.message, "route-bridge-hint");
        var retry = el("button", "route-bridge-retry", "重试", "route-bridge-retry");
        retry.type = "button";
        retry.addEventListener("click", state.bridgeError.retry === "stop" ? stopBridge : startBridge);
        line.appendChild(retry);
        bridgeListEl.appendChild(line);
      } else if (active) {
        bridgeListEl.appendChild(el("div", "route-bridge-hint", "有进行中的任务，停止前请先取消。", "route-bridge-hint"));
      }
    }

    function renderBridgeWorkspaces() {
      if (!bridgeWorkspaceEl) return;
      var selected = bridgeWorkspaceEl.value;
      bridgeWorkspaceEl.innerHTML = "";
      state.workspaces.forEach(function (ws) {
        var option = document.createElement("option");
        option.value = String(ws.id);
        option.textContent = ws.folder_name || ws.absolute_path || ws.folder_path;
        bridgeWorkspaceEl.appendChild(option);
      });
      if (state.workspaces.some(function (ws) { return String(ws.id) === selected; })) bridgeWorkspaceEl.value = selected;
    }

    // systemctl start/stop wait for the job to finish; with Type=notify the
    // start job completes only after the bridge sends READY=1.
    // ready/inactive, so a single probe after the RPC is enough: no timer and
    // no "starting, refresh later" hint that goes stale until a page switch.
    function probeBridgeOnly() {
      return call("router.workers", {}).then(function (workers) {
        state.workers = Array.isArray(workers) ? workers : [];
        renderBridgePanel();
        return null;
      }).catch(function () { return null; });
    }

    function startBridge() {
      state.bridgeError = null;
      renderBridgePanel();
      call("router.bridge_start", {}).then(function () {
        return probeBridgeOnly();
      }).catch(function (err) {
        state.bridgeError = { message: "启动超时，请检查日志或重试：" + (err && err.message || err), retry: "start" };
        renderBridgePanel();
      });
    }

    function stopBridge() {
      state.bridgeError = null;
      renderBridgePanel();
      call("router.bridge_stop", {}).then(function () {
        return probeBridgeOnly();
      }).catch(function (err) {
        state.bridgeError = { message: "停止超时，请检查日志或重试：" + (err && err.message || err), retry: "stop" };
        renderBridgePanel();
      });
    }

    function createInstance() {
      if (!bridgeWorkspaceEl || !bridgeWorkspaceEl.value) return;
      var ws = state.workspaces.filter(function (item) { return String(item.id) === bridgeWorkspaceEl.value; })[0] || {};
      call("router.instance_create", {
        workspace_id: Number(bridgeWorkspaceEl.value),
        workspace: ws.absolute_path || ws.folder_path || "",
      }).then(function () { return refresh(); }).catch(function (err) {
        window.alert("新建实例失败：" + (err && err.message || err));
      });
    }

    function label(row) {
      if (row.reportStatus === "ready") return "ready";
      if (row.reportStatus === "blocked") return "blocked";
      if (row.reportStatus === "failed") return "failed";
      if (row.reportStatus === "dropped") return "dropped";
      return row.assignmentStatus || row.taskStatus || "open";
    }

    function groupOf(row) {
      if (row.reviewedAt) return "done";
      if (row.reportStatus === "ready") return "review";
      if (row.reportStatus === "blocked" || row.reportStatus === "failed") return "blocked";
      if (row.reportStatus === "dropped") return "done";
      return "working";
    }

    function canReview(row) {
      return !row.reviewedAt && (row.reportStatus === "ready" || row.reportStatus === "blocked" || row.reportStatus === "failed");
    }

    function renderGroups() {
      listEl.innerHTML = "";
      var groups = [
        { key: "review", title: "待验收" },
        { key: "blocked", title: "待处理" },
        { key: "working", title: "进行中" },
        { key: "done", title: "已完成" },
      ];
      var hasWork = false;
      groups.forEach(function (group) {
        var rows = state.tasks.filter(function (row) { return groupOf(row) === group.key; });
        if (!rows.length) return;
        hasWork = true;
        var section = el("div", "route-group", null, "route-group");
        section.appendChild(el("div", "route-group-title", group.title + " · " + rows.length, "route-group-title"));
        rows.forEach(function (row) { section.appendChild(renderRow(row)); });
        listEl.appendChild(section);
      });
      if (!hasWork) listEl.appendChild(el("div", "route-empty", "还没有任务。用上面的表单派工。", "route-empty"));
    }

    function progressText(assignmentId) {
      var events = state.progress[assignmentId] || [];
      if (!events.length) return "";
      var latest = events[events.length - 1];
      if (latest.kind === "tool_call") {
        return (latest.status || "running") + " · " + (latest.name || latest.toolCallId || "tool");
      }
      return (latest.text || "").slice(0, 120);
    }

    function renderRow(row) {
      var wrap = el("div", "route-task", null, "route-task");
      var head = el("div", "route-task-head", null, "route-task-head");
      head.appendChild(el("span", "route-task-title", row.title || ("task " + row.taskId), "route-task-title"));
      head.appendChild(el("span", "route-task-worker", row.workerId || "—", "route-task-worker"));
      head.appendChild(el("span", "route-task-status", label(row), "route-task-status"));
      head.addEventListener("click", function () {
        state.expanded[row.taskId] = !state.expanded[row.taskId];
        renderGroups();
      });
      wrap.appendChild(head);

      if (groupOf(row) === "working") {
        var progress = progressText(row.assignmentId);
        if (progress) wrap.appendChild(el("div", "route-task-progress", progress, "route-task-progress"));
        var cancelBtn = el("button", "route-cancel-btn", "取消", "route-cancel-btn");
        cancelBtn.addEventListener("click", function () { cancel(row); });
        wrap.appendChild(cancelBtn);
      }

      if (canReview(row)) {
        var reviewBtn = el("button", "route-review-btn", "验收", "route-review-btn");
        reviewBtn.addEventListener("click", function (event) {
          if (event) event.stopPropagation();
          review(row);
        });
        head.appendChild(reviewBtn);
      }

      if (row.taskStatus !== "ended" && groupOf(row) !== "working") {
        var continueBtn = el("button", "route-continue-btn", "继续", "route-continue-btn");
        continueBtn.addEventListener("click", function (event) {
          if (event) event.stopPropagation();
          continueTask(row);
        });
        head.appendChild(continueBtn);

        var closeBtn = el("button", "route-close-btn", "结束", "route-close-btn");
        closeBtn.addEventListener("click", function (event) {
          if (event) event.stopPropagation();
          closeTask(row);
        });
        head.appendChild(closeBtn);
      }

      if (state.expanded[row.taskId]) {
        var detail = el("div", "route-task-detail", null, "route-task-detail");
        detail.appendChild(el("div", "route-detail-label", "任务", "route-detail-label"));
        detail.appendChild(el("pre", "route-detail-text", row.prompt || "", "route-detail-text"));
        if (row.assignments && row.assignments.length) {
          detail.appendChild(el("div", "route-detail-label", "执行记录", "route-detail-label"));
          row.assignments.forEach(function (item) {
            var line = el("div", "route-assignment", null, "route-assignment");
            line.appendChild(el("span", "route-assignment-head",
              "#" + item.assignmentId + " · " + (item.reportStatus || item.assignmentStatus || "open"), "route-assignment-head"));
            if (item.acpSessionId) {
              line.appendChild(el("span", "route-assignment-session", item.acpSessionId, "route-assignment-session"));
            }
            detail.appendChild(line);
            if (item.summary) {
              detail.appendChild(el("pre", "route-assignment-summary", item.summary, "route-assignment-summary"));
            }
            if (item.reviewedAt) {
              detail.appendChild(el("div", "route-detail-meta",
                "已验收 · " + item.reviewedBy + " · " + item.reviewedAt, "route-detail-meta"));
            }
          });
        } else {
          if (row.summary) {
            detail.appendChild(el("div", "route-detail-label", "报告", "route-detail-label"));
            detail.appendChild(el("pre", "route-detail-text", row.summary, "route-detail-text"));
          }
          if (row.acpSessionId) {
            detail.appendChild(el("div", "route-detail-meta", "ACP session · " + row.acpSessionId, "route-detail-meta"));
          }
        }
        if (row.reviewedAt) {
          detail.appendChild(el("div", "route-detail-meta", "已验收 · " + row.reviewedBy + " · " + row.reviewedAt, "route-detail-meta"));
        }
        wrap.appendChild(detail);
      }
      return wrap;
    }

    function renderGovernance() {
      var area = state.area || { router_holder: "agent", title: "路由" };
      titleEl.textContent = area.title || "路由";
      holderEl.textContent = "router_holder: " + area.router_holder;
      holderBtn.textContent = area.router_holder === "human" ? "交还 agent" : "接管";
      if (boundSessionEl) {
        var bound = area.governance_session_id;
        boundSessionEl.textContent = "绑定会话: " + (bound == null ? "—" : "#" + bound);
      }
      if (bindSessionBtn) bindSessionBtn.disabled = App.currentSessionId == null;
      noticeEl.hidden = area.router_holder !== "human";
    }

    function renderWorkers() {
      workerListEl.innerHTML = "";
      workerListEl.appendChild(el("div", "route-worker-title", "可选 worker", "route-worker-title"));
      var types = [];
      state.workers.forEach(function (worker) {
        var type = worker.type || "default";
        if (types.indexOf(type) < 0) types.push(type);
      });
      types.forEach(function (type) {
        workerListEl.appendChild(el("div", "route-worker-type", type, "route-worker-type"));
        state.workers.filter(function (worker) { return (worker.type || "default") === type; }).forEach(function (worker) {
          var online = !!(worker.bridge && worker.bridge.online);
          var row = el("div", "route-worker-item", null, "route-worker-item");
          row.appendChild(el("span", "route-worker-name", worker.name || worker.instance || worker.id, "route-worker-name"));
          row.appendChild(el("span", "route-worker-id", worker.instance || worker.id, "route-worker-id"));
          row.appendChild(el("span", "route-worker-status" + (online ? " online" : " offline"), online ? "在线" : "离线", "route-worker-status"));
          row.appendChild(el("span", "route-worker-desc", worker.description || worker.command, "route-worker-desc"));
          workerListEl.appendChild(row);
          if (!online) {
            workerListEl.appendChild(el("div", "route-worker-hint", "启动：" + startCommand(worker), "route-worker-hint"));
          }
        });
      });

      var selected = workerSelectEl.value;
      workerSelectEl.innerHTML = "";
      state.workers.forEach(function (worker) {
        var option = document.createElement("option");
        option.value = worker.id;
        option.textContent = (worker.name || worker.instance || worker.id) + (worker.bridge && worker.bridge.online ? "" : "（离线）");
        workerSelectEl.appendChild(option);
      });
      if (state.workers.some(function (worker) { return worker.id === selected; })) {
        workerSelectEl.value = selected;
      }

      syncCwdMachine();
      if (chatWorkerEl) {
        var chatSelected = chatWorkerEl.value;
        chatWorkerEl.innerHTML = "";
        state.workers.forEach(function (worker) {
          var option = document.createElement("option");
          option.value = worker.id;
          option.textContent = (worker.name || worker.instance || worker.id) + (worker.bridge && worker.bridge.online ? "" : "（离线）");
          chatWorkerEl.appendChild(option);
        });
        if (state.workers.some(function (worker) { return worker.id === chatSelected; })) {
          chatWorkerEl.value = chatSelected;
        }
      }
      syncWorkerAvailability();
    }

    function refresh() {
      if (state.refreshing) return Promise.resolve();
      state.refreshing = true;
      return call("router.state", {}).then(function (area) {
        state.area = area;
        renderGovernance();
        return call("router.workers", {});
      }).then(function (workers) {
        state.workers = Array.isArray(workers) ? workers : [];
        if (state.bridgeError && state.bridgeError.retry === "start"
            && state.workers.some(function (worker) { return worker.bridge && worker.bridge.online; })) {
          state.bridgeError = null;
        }
        renderWorkers();
        return call("workspace.list", {});
      }).then(function (workspaces) {
        state.workspaces = Array.isArray(workspaces) ? workspaces : [];
        renderBridgeWorkspaces();
        return call("router.tasks", {});
      }).then(function (tasks) {
        state.tasks = Array.isArray(tasks) ? tasks : [];
        renderGroups();
        renderBridgePanel();
        return null;
      }).catch(function (err) {
        listEl.innerHTML = "";
        listEl.appendChild(el("div", "route-empty", "刷新失败：" + (err && err.message || err), "route-empty"));
      }).then(function () { state.refreshing = false; });
    }

    // The periodic refresh only follows task progress. Bridge health is
    // probed on view enter and by the explicit refresh button, never on a timer.
    function refreshTasksOnly() {
      return call("router.tasks", {}).then(function (tasks) {
        state.tasks = Array.isArray(tasks) ? tasks : [];
        renderGroups();
        renderBridgePanel();
        return null;
      }).catch(function () {});
    }

    function review(row) {
      call("router.review", { report_id: row.reportId, reviewed_by: "human" }).then(refresh).catch(function (err) {
        window.alert("验收失败：" + (err && err.message || err));
      });
    }

    function continueTask(row) {
      var prompt = window.prompt("在这个 worker 会话中继续做什么？", "");
      if (prompt == null) return;
      prompt = prompt.trim();
      if (!prompt) return;
      call("router.task_continue", { task_id: row.taskId, prompt: prompt, description: "继续任务" }).then(refresh).catch(function (err) {
        window.alert("继续失败：" + (err && err.message || err));
      });
    }

    function closeTask(row) {
      if (!window.confirm("结束这个 Task？结束后不能继续。")) return;
      call("router.task_close", { task_id: row.taskId }).then(refresh).catch(function (err) {
        window.alert("结束失败：" + (err && err.message || err));
      });
    }

    function cancel(row) {
      call("router.cancel", { assignment_id: row.assignmentId }).then(function (result) {
        if (result && result.ok) refresh();
        else window.alert("取消失败：" + ((result && result.error) || "worker 已结束"));
      }).catch(function (err) {
        window.alert("取消失败：" + (err && err.message || err));
      });
    }

    function onStreamEvent(frame) {
      if (!frame) return;
      if (frame.type === "progress" && frame.assignmentId != null) {
        var id = frame.assignmentId;
        var events = state.progress[id] || (state.progress[id] = []);
        events.push(frame.update || {});
        if (events.length > 20) events.shift();
        renderGroups();
      } else if (frame.type === "report") {
        if (frame.assignmentId != null) delete state.progress[frame.assignmentId];
        refresh();
      } else if (frame.type === "chat" && frame.sessionId === state.chatSessionId && frame.update) {
        if (frame.update.kind === "text" || frame.update.kind === "reasoning") {
          chatAppend("worker", frame.update.text || "");
        }
      }
    }

    function renderChat() {
      if (!chatLogEl) return;
      chatLogEl.innerHTML = "";
      if (!state.chatMessages.length) {
        chatLogEl.appendChild(el("div", "route-chat-empty", state.chatSessionId ? "发一条消息开始对话。" : "选择 worker 并开会话，即可直接对话。", "route-chat-empty"));
        return;
      }
      state.chatMessages.forEach(function (message) {
        var row = el("div", "route-chat-row route-chat-from-" + message.role, null, "route-chat-row");
        row.appendChild(el("span", "route-chat-role", message.role === "user" ? "human" : "worker", "route-chat-role"));
        row.appendChild(el("pre", "route-chat-text", message.text, "route-chat-text"));
        chatLogEl.appendChild(row);
      });
      chatLogEl.scrollTop = chatLogEl.scrollHeight;
    }

    function chatAppend(role, text) {
      if (!text) return;
      var last = state.chatMessages[state.chatMessages.length - 1];
      if (last && last.role === role) last.text += text;
      else state.chatMessages.push({ role, text });
      if (state.chatMessages.length > 200) state.chatMessages.shift();
      renderChat();
    }

    function setChatActive(active) {
      state.chatSessionId = active ? state.chatSessionId : null;
      if (chatOpenBtn) chatOpenBtn.hidden = active;
      if (chatCloseBtn) chatCloseBtn.hidden = !active;
      if (chatWorkerEl) chatWorkerEl.disabled = active;
      if (chatInputEl) chatInputEl.disabled = !active;
      if (chatSendBtn) chatSendBtn.disabled = !active;
      renderChat();
      if (!active) syncWorkerAvailability();
    }

    function stopStream() {
      if (state.streamCancel) { state.streamCancel(); state.streamCancel = null; }
      if (state.stream) { state.stream.catch(function () {}); state.stream = null; }
    }

    holderBtn.addEventListener("click", function () {
      var next = state.area && state.area.router_holder === "human" ? "agent" : "human";
      var payload = { holder: next };
      // session_id is validated as string|number; sending null fails the RPC.
      // The area is already bound on view enter, so only send it when present.
      if (App.currentSessionId != null) payload.session_id = App.currentSessionId;
      call("router.set_holder", payload).then(function (area) {
        if (area) { state.area = area; renderGovernance(); }
        return refresh();
      }).catch(function (err) {
        window.alert("切换 router 角色失败：" + (err && err.message || err));
      });
    });

    // Binding is explicit: entering the view must not silently rebind the
    // governance session (that command requires explicit confirmation).
    if (bindSessionBtn) {
      bindSessionBtn.addEventListener("click", function () {
        if (App.currentSessionId == null) {
          window.alert("没有当前会话，无法绑定");
          return;
        }
        call("router.bind_session", { session_id: App.currentSessionId }).then(function () {
          return refresh();
        }).catch(function (err) {
          window.alert("绑定会话失败：" + (err && err.message || err));
        });
      });
    }

    if (chatOpenBtn) {
      chatOpenBtn.addEventListener("click", function () {
        var workerId = chatWorkerEl && chatWorkerEl.value;
        if (!workerId) return;
        var selectedWorker = state.workers.filter(function (worker) { return worker.id === workerId; })[0];
        if (!selectedWorker) return;
        call("router.chat_open", {
          workspace_id: selectedWorker.workspace_id,
          instance: selectedWorker.instance,
        }).then(function (opened) {
          state.chatMessages = [];
          state.chatSessionId = opened.sessionId;
          setChatActive(true);
        }).catch(function (err) {
          window.alert("开会话失败：" + (err && err.message || err));
        });
      });
    }

    if (chatCloseBtn) {
      chatCloseBtn.addEventListener("click", function () {
        if (!state.chatSessionId) return;
        call("router.chat_close", { session_id: state.chatSessionId }).catch(function () {}).then(function () {
          setChatActive(false);
        });
      });
    }

    if (chatForm) {
      chatForm.addEventListener("submit", function (event) {
        event.preventDefault();
        var text = chatInputEl.value.trim();
        if (!state.chatSessionId || !text) return;
        var sessionId = state.chatSessionId;
        chatInputEl.value = "";
        chatAppend("user", text);
        call("router.chat_prompt", { session_id: sessionId, text: text }).catch(function (err) {
          chatAppend("worker", "发送失败：" + (err && err.message || err));
        });
      });
    }

    setChatActive(false);
    if (workerSelectEl) {
      workerSelectEl.addEventListener("change", function () { syncCwdMachine(); syncWorkerAvailability(); });
    }
    if (chatWorkerEl) chatWorkerEl.addEventListener("change", syncWorkerAvailability);
    if (refreshWorkersBtn) refreshWorkersBtn.addEventListener("click", function () { refresh(); });
    if (bridgeCreateBtn) bridgeCreateBtn.addEventListener("click", createInstance);

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var payload = {
        description: descriptionEl.value.trim(),
        prompt: promptEl.value.trim(),
      };
      var selectedWorker = state.workers.filter(function (worker) { return worker.id === workerSelectEl.value; })[0];
      if (selectedWorker) {
        payload.workspace_id = selectedWorker.workspace_id;
        payload.instance = selectedWorker.instance;
      }
      if (!payload.description || !payload.prompt) return;
      var cwd = cwdEl.value.trim();
      if (cwd) payload.cwd = { path: cwd, machine: cwdMachineEl ? cwdMachineEl.value : "host" };
      call("router.task_dispatch", payload).then(function () {
        descriptionEl.value = "";
        promptEl.value = "";
        cwdEl.value = "";
        syncCwdMachine();
        return refresh();
      }).catch(function (err) {
        window.alert("派工失败：" + (err && err.message || err));
      });
    });

    function stopPolling() {
      if (state.timer) { clearInterval(state.timer); state.timer = null; }
    }

    App.routerUI = {
      onViewChange: function (name) {
        if (name !== "router") { stopPolling(); stopStream(); return; }
        // Governance session binding is an explicit action (the "绑定当前会话"
        // button), never a side effect of opening the view.
        refresh();
        if (!state.timer) state.timer = setInterval(refreshTasksOnly, 3000);
        if (!state.stream) {
          state.stream = window.AgentClient.call("router.subscribe", {}, onStreamEvent);
          state.streamCancel = function () {
            if (window.AgentClient.cancel && state.stream && state.stream.callId) {
              window.AgentClient.cancel(state.stream.callId);
            }
          };
          state.stream.catch(function () {}).then(function () {
            if (state.stream) { state.stream = null; state.streamCancel = null; }
          });
        }
      },
      refresh: refresh,
    };
  };
})();
