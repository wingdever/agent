"use strict";

// route-page: 单 page 的治理视图。human 与 agent 共用一份 Task/Assignment/Report，
// router_holder 决定 agent 治理会话是否收发消息。有进行中工作时轮询刷新，
// 全部收尾后停止；派工、接管与验收后立即刷新。

(function () {
  var App = (window.App = window.App || {});

  App.initPageUI = function initPageUI() {
    var root = document.getElementById("routePage");
    var titleEl = document.getElementById("routePageTitle");
    var holderEl = document.getElementById("routeHolder");
    var holderBtn = document.getElementById("routeHolderBtn");
    var noticeEl = document.getElementById("routePauseNotice");
    var workerListEl = document.getElementById("routeWorkerList");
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
      App.pageUI = { onViewChange: function () {}, refresh: function () {} };
      return;
    }

    var state = {
      area: null, workers: [], tasks: [], progress: {}, refreshing: false,
      timer: null, expanded: {}, stream: null, streamCancel: null,
      chatSessionId: null, chatMessages: [],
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
          var row = el("div", "route-worker-item", null, "route-worker-item");
          row.appendChild(el("span", "route-worker-name", worker.name || worker.instance || worker.id, "route-worker-name"));
          row.appendChild(el("span", "route-worker-id", worker.instance || worker.id, "route-worker-id"));
          row.appendChild(el("span", "route-worker-desc", worker.description || worker.command, "route-worker-desc"));
          workerListEl.appendChild(row);
        });
      });

      var selected = workerSelectEl.value;
      workerSelectEl.innerHTML = "";
      state.workers.forEach(function (worker) {
        var option = document.createElement("option");
        option.value = worker.id;
        option.textContent = worker.name || worker.instance || worker.id;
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
          option.textContent = worker.name || worker.instance || worker.id;
          chatWorkerEl.appendChild(option);
        });
        if (state.workers.some(function (worker) { return worker.id === chatSelected; })) {
          chatWorkerEl.value = chatSelected;
        }
      }
    }

    function refresh() {
      if (state.refreshing) return Promise.resolve();
      state.refreshing = true;
      return call("page.state", {}).then(function (area) {
        state.area = area;
        renderGovernance();
        return call("page.workers", {});
      }).then(function (workers) {
        state.workers = Array.isArray(workers) ? workers : [];
        renderWorkers();
        return call("page.tasks", {});
      }).then(function (tasks) {
        state.tasks = Array.isArray(tasks) ? tasks : [];
        renderGroups();
        return null;
      }).catch(function (err) {
        listEl.innerHTML = "";
        listEl.appendChild(el("div", "route-empty", "刷新失败：" + (err && err.message || err), "route-empty"));
      }).then(function () { state.refreshing = false; });
    }

    function review(row) {
      call("page.review", { report_id: row.reportId, reviewed_by: "human" }).then(refresh).catch(function (err) {
        window.alert("验收失败：" + (err && err.message || err));
      });
    }

    function continueTask(row) {
      var prompt = window.prompt("在这个 worker 会话中继续做什么？", "");
      if (prompt == null) return;
      prompt = prompt.trim();
      if (!prompt) return;
      call("page.continue", { task_id: row.taskId, prompt: prompt, description: "继续任务" }).then(refresh).catch(function (err) {
        window.alert("继续失败：" + (err && err.message || err));
      });
    }

    function closeTask(row) {
      if (!window.confirm("结束这个 Task？结束后不能继续。")) return;
      call("page.task_close", { task_id: row.taskId }).then(refresh).catch(function (err) {
        window.alert("结束失败：" + (err && err.message || err));
      });
    }

    function cancel(row) {
      call("page.cancel", { assignment_id: row.assignmentId }).then(function (result) {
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
      call("page.set_holder", payload).then(function (area) {
        if (area) { state.area = area; renderGovernance(); }
        return refresh();
      }).catch(function (err) {
        window.alert("切换 router 角色失败：" + (err && err.message || err));
      });
    });

    if (chatOpenBtn) {
      chatOpenBtn.addEventListener("click", function () {
        var workerId = chatWorkerEl && chatWorkerEl.value;
        if (!workerId) return;
        call("page.chat_open", { worker_id: workerId }).then(function (opened) {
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
        call("page.chat_close", { session_id: state.chatSessionId }).catch(function () {}).then(function () {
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
        call("page.chat_prompt", { session_id: sessionId, text: text }).catch(function (err) {
          chatAppend("worker", "发送失败：" + (err && err.message || err));
        });
      });
    }

    setChatActive(false);
    if (workerSelectEl) workerSelectEl.addEventListener("change", syncCwdMachine);

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var payload = {
        description: descriptionEl.value.trim(),
        prompt: promptEl.value.trim(),
      };
      if (workerSelectEl.value) payload.worker_id = workerSelectEl.value;
      if (!payload.description || !payload.prompt) return;
      var cwd = cwdEl.value.trim();
      if (cwd) payload.cwd = { path: cwd, machine: cwdMachineEl ? cwdMachineEl.value : "host" };
      call("page.dispatch", payload).then(function () {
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

    App.pageUI = {
      onViewChange: function (name) {
        if (name !== "page") { stopPolling(); stopStream(); return; }
        // The one interaction area binds to the session the human is looking
        // at, so agent-held reports return to the right governance session.
        if (App.currentSessionId != null) {
          call("page.bind_session", { session_id: App.currentSessionId }).catch(function () {});
        }
        refresh();
        if (!state.timer) state.timer = setInterval(refresh, 3000);
        if (!state.stream) {
          state.stream = window.AgentClient.call("page.subscribe", {}, onStreamEvent);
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
