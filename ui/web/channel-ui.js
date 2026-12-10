"use strict";

// channels-page: consumer view of channel services. Two instance modes:
//   agent  — inbound messages run a profile turn (automatic).
//   manual — inbound messages only show in the chat view for a human to answer.
// Status is pulled via channel.list on view enter and by the refresh button.
(function () {
  var App = (window.App = window.App || {});

  App.initChannelsUI = function initChannelsUI() {
    var page = document.getElementById("channelsPage");
    var refreshBtn = document.getElementById("channelsRefresh");
    var listEl = document.getElementById("channelsList");
    if (listEl && window.App.mountSidebarPane) window.App.mountSidebarPane("channels", listEl);
    var detailEl = document.getElementById("channelsDetail");

    if (!page || !listEl || !detailEl) {
      App.channelsUI = { onViewChange: function () {}, refresh: function () {} };
      return;
    }

    var state = {
      channels: [], selectedId: null, agents: [], agentLoaded: false,
      serviceInfo: null,
      chat: null, // { instanceId, conversations: [], conversationKey: null, messages: [], stream: null }
    };

    function el(tag, cls, text, name) {
      var node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text != null) node.textContent = text;
      if (name) node.setAttribute("data-name", name);
      return node;
    }

    function selected() {
      for (var i = 0; i < state.channels.length; i += 1) {
        if (String(state.channels[i].instanceId) === String(state.selectedId)) return state.channels[i];
      }
      return null;
    }

    function applySnapshot(rows) {
      state.channels = Array.isArray(rows) ? rows.slice() : [];
      var found = state.channels.some(function (row) { return String(row.instanceId) === String(state.selectedId); });
      if (!found) state.selectedId = state.channels.length ? state.channels[0].instanceId : null;
      render();
    }

    function loadAgents() {
      if (state.agentLoaded) return;
      state.agentLoaded = true;
      window.AgentClient.call("agent.list", {}).then(function (result) {
        state.agents = (result && result.agents) || [];
        render();
      }).catch(function () {});
    }

    function formatTime(value) {
      if (!value) return "—";
      try { return new Date(String(value).replace(" ", "T")).toLocaleString(); }
      catch (_) { return String(value); }
    }

    function statusLabel(row) {
      if (row.reason === "storage-only") return "仅存储";
      if (row.connected === false) return "已断开";
      if (row.available === false) return "不可用";
      return row.messages || "connected";
    }

    function renderServiceInfo() {
      var info = state.serviceInfo;
      if (!info) return null;
      var head = el("div", "channels-service-info", null, "channels-service-info");
      var dot = el("span", "channels-service-dot " + (info.configFound && info.connectedCount > 0 ? "on" : "off"));
      head.appendChild(dot);
      head.appendChild(el("span", "channels-service-path", info.configFound ? info.repoPath : "service 配置未找到", "channels-service-path"));
      head.appendChild(el("span", "channels-service-count",
        info.connectedCount + "/" + info.instanceCount + " 已连接", "channels-service-count"));
      head.title = info.configFile || "";
      return head;
    }

    function renderList() {
      listEl.textContent = "";
      var infoHead = renderServiceInfo();
      if (infoHead) listEl.appendChild(infoHead);
      if (!state.channels.length) {
        var empty = el("div", "channels-empty", null, "channels-empty");
        empty.appendChild(el("div", "channels-empty-title", "未配置通道实例"));
        empty.appendChild(el("div", "channels-empty-hint", "在 channel-service 仓库的 channels.json 中启用实例；agent 会自动发现"));
        listEl.appendChild(empty);
        return;
      }
      state.channels.forEach(function (row) {
        var item = el("button", "channels-list-item", null, "channels-list-item");
        item.type = "button";
        item.setAttribute("data-id", String(row.instanceId));
        if (String(row.instanceId) === String(state.selectedId)) item.classList.add("active");
        item.appendChild(el("span", "channels-list-name", row.instanceId || String(row.instanceId), "channels-list-name"));
        item.appendChild(el("span", "channels-list-status " + statusLabel(row), statusLabel(row), "channels-list-status"));
        item.appendChild(el("span", "channels-list-mode", row.mode === "storage" ? "仅存储" : row.mode === "manual" ? "手动" : "自动", "channels-list-mode"));
        item.addEventListener("click", function () {
          closeChat();
          state.selectedId = row.instanceId;
          render();
        });
        listEl.appendChild(item);
      });
    }

    function renderDetail() {
      detailEl.textContent = "";
      var row = selected();
      if (!row) {
        detailEl.appendChild(el("div", "channels-detail-empty", state.channels.length ? "选择一个实例查看详情" : "正在加载通道状态…", "channels-detail-empty"));
        return;
      }
      if (state.chat && state.chat.instanceId === row.instanceId) {
        renderChat(row);
        return;
      }

      var head = el("div", "channels-detail-head", null, "channels-detail-head");
      head.appendChild(el("span", "channels-detail-title", row.instanceId || String(row.instanceId), "channels-detail-title"));
      head.appendChild(el("span", "channels-detail-status " + statusLabel(row), statusLabel(row), "channels-detail-status"));
      detailEl.appendChild(head);

      var features = Array.isArray(row.features) ? row.features.join(", ") : "—";
      var fields = el("div", "channels-fields", null, "channels-fields");
      [
        ["实例 id", row.instanceId],
        ["endpoint", row.endpoint || "—"],
        ["消息流", row.messages || "unknown"],
       ["交互流", row.interactions || "disabled"],
        ["服务能力", features],
        ["bearer token", row.tokenPresent ? "已配置" : "未配置"],
        ["历史读取", row.historyAvailable ? "可用" : "不可用"],
      ].concat(row.available === false ? [["不可用原因", row.reason || "服务未就绪"]] : []).forEach(function (pair) {
        var line = el("div", "channels-field", null, "channels-field");
        line.appendChild(el("span", "channels-field-label", pair[0], "channels-field-label"));
        line.appendChild(el("span", "channels-field-value", pair[1] == null ? "—" : String(pair[1]), "channels-field-value"));
        fields.appendChild(line);
      });

      // Mode switch: agent (automatic turn) vs manual (chat view).
      var modeRow = el("div", "channels-field", null, "channels-field");
      modeRow.appendChild(el("span", "channels-field-label", "模式", "channels-field-label"));
      var modeSelect = el("select", "channels-mode-select", null, "channels-mode-select");
      [["agent", "自动（agent profile）"], ["manual", "手动（对话测试）"]].forEach(function (pair) {
        var option = el("option", null, pair[1], null);
        option.value = pair[0];
        if ((row.mode || "agent") === pair[0]) option.selected = true;
        modeSelect.appendChild(option);
      });
      modeSelect.addEventListener("change", function () {
        window.AgentClient.call("channel.setMode", { id: row.instanceId, mode: modeSelect.value }).then(function (updated) {
          if (updated) {
            for (var i = 0; i < state.channels.length; i += 1) {
              if (String(state.channels[i].instanceId) === String(updated.instanceId)) { state.channels[i] = updated; break; }
            }
          }
          render();
          if (App.toast) App.toast("已切换模式");
        }).catch(function (err) {
          if (App.reportError) App.reportError("切换模式失败", err);
          render();
        });
      });
      modeRow.appendChild(modeSelect);
      if (row.reason !== "storage-only") fields.appendChild(modeRow);

      var bindRow = el("div", "channels-field", null, "channels-field");
      bindRow.appendChild(el("span", "channels-field-label", "agent 配置档", "channels-field-label"));
      var select = el("select", "channels-agent-select", null, "channels-agent-select");
      var globalOption = el("option", null, "主智能（默认）", null);
      globalOption.value = "";
      if (!row.agent) globalOption.selected = true;
      select.appendChild(globalOption);
      state.agents.forEach(function (profile) {
        var option = el("option", null, profile.name + " (" + profile.id + ")", null);
        option.value = profile.id;
        if (row.agent === profile.id) option.selected = true;
        select.appendChild(option);
      });
      select.addEventListener("change", function () {
        window.AgentClient.call("channel.setAgent", { id: row.instanceId, agent: select.value || null }).then(function (updated) {
          if (updated) {
            for (var i = 0; i < state.channels.length; i += 1) {
              if (String(state.channels[i].instanceId) === String(updated.instanceId)) { state.channels[i] = updated; break; }
            }
          }
          render();
          if (App.toast) App.toast("已更新 agent 绑定");
        }).catch(function (err) {
          if (App.reportError) App.reportError("更新 agent 绑定失败", err);
          render();
        });
      });
      bindRow.appendChild(select);
      if (row.reason !== "storage-only") fields.appendChild(bindRow);
      detailEl.appendChild(fields);

      var actions = el("div", "channels-actions", null, "channels-actions");
      if (row.reason === "storage-only") {
        var historyBtn = el("button", "btn", "查看历史", "channels-history-btn");
        historyBtn.type = "button";
        historyBtn.addEventListener("click", function () { openChat(row.instanceId, true); });
        actions.appendChild(historyBtn);
      } else if (row.connected === false || row.available === false) {
        var reconnectBtn = el("button", "btn btn-primary", "连接 service", "channels-reconnect-btn");
        reconnectBtn.type = "button";
        reconnectBtn.addEventListener("click", function () { reconnect(row.instanceId); });
        actions.appendChild(reconnectBtn);
      } else {
        var disconnectBtn = el("button", "btn", "断开连接", "channels-disconnect-btn");
        disconnectBtn.type = "button";
        disconnectBtn.addEventListener("click", function () { disconnect(row.instanceId); });
        actions.appendChild(disconnectBtn);
      }
      if (row.mode === "manual" && row.connected !== false && row.available !== false) {
        var chatBtn = el("button", "btn", "打开对话", "channels-chat-btn");
        chatBtn.type = "button";
        chatBtn.addEventListener("click", function () { openChat(row.instanceId); });
        actions.appendChild(chatBtn);
      }
      if (actions.childNodes.length) detailEl.appendChild(actions);
    }

    // ---- manual chat view ------------------------------------------------
    function closeChat() {
      var chat = state.chat;
      state.chat = null;
      if (!chat) return;
      if (chat.stream && window.AgentClient.cancel) {
        window.AgentClient.cancel(chat.stream.callId);
      }
    }

    function openChat(id, storageOnly) {
      closeChat();
      state.chat = {
        instanceId: id, conversations: [], conversationKey: null,
        messages: [], stream: null, storageOnly: Boolean(storageOnly),
      };
      render();
      window.AgentClient.call("channel.conversations", { id: id }).then(function (rows) {
        if (!state.chat || state.chat.instanceId !== id) return;
        state.chat.conversations = rows || [];
        render();
      }).catch(function (err) {
        if (App.reportError) App.reportError("读取会话失败", err);
      });
    }

    function openConversation(conv) {
      var chat = state.chat;
      if (!chat) return;
      var key = conv.conversationKey;
      if (chat.stream && window.AgentClient.cancel) window.AgentClient.cancel(chat.stream.callId);
      chat.conversationKey = key;
      chat.senderId = conv.senderId || "";
      chat.recvType = conv.recvType || "group";
      chat.messages = [];
      chat.stream = null;
      render();
      window.AgentClient.call("channel.history", { id: chat.instanceId, conversationKey: key }).then(function (rows) {
        if (!state.chat || state.chat.conversationKey !== key) return;
        state.chat.messages = (rows || []).map(function (row) {
          return { text: (row.messages || []).map(function (m) { return m.content || ""; }).join("\n"), eventId: row.eventId };
        });
        renderMessages();
      }).catch(function (err) {
        if (App.reportError) App.reportError("读取历史失败", err);
      });
      // Streaming inbound messages for live instances only; a storage-only
      // instance has no service endpoint to subscribe to.
      if (chat.storageOnly) return;
      chat.stream = window.AgentClient.call("channel.subscribe", { id: chat.instanceId }, function (event) {
        if (!state.chat || state.chat.conversationKey !== event.message.conversationKey) return;
        // A brand-new conversation may have no senderId from history yet;
        // the inbound frame carries it, so remember it for replies.
        if (event.message.senderId) state.chat.senderId = event.message.senderId;
        if (event.message.recvType) state.chat.recvType = event.message.recvType;
        state.chat.messages.push({
          text: (event.message.messages || []).map(function (m) { return m.content || ""; }).join("\n"),
          eventId: event.message.eventId,
        });
        renderMessages();
      });
    }

    function renderChat(row) {
      var chat = state.chat;
      var head = el("div", "channels-detail-head", null, "channels-detail-head");
      head.appendChild(el("span", "channels-detail-title", row.instanceId + (chat.storageOnly ? " · 历史查看" : " · 对话测试"), "channels-detail-title"));
      var back = el("button", "btn btn-sm", "返回", "channels-chat-back");
      back.type = "button";
      back.addEventListener("click", function () { closeChat(); render(); });
      head.appendChild(back);
      detailEl.appendChild(head);

      var body = el("div", "channels-chat-body", null, "channels-chat-body");
      var convEl = el("div", "channels-chat-conversations", null, "channels-chat-conversations");
      chat.conversations.forEach(function (conv) {
        var item = el("button", "channels-chat-conv", null, "channels-chat-conv");
        item.type = "button";
        if (conv.conversationKey === chat.conversationKey) item.classList.add("active");
        var label = conv.recvType === "group" ? "群聊" : (conv.recvType === "user" ? "私聊" : "会话");
        var idText = String(conv.conversationKey || "").slice(0, 8);
        var top = el("span", "channels-chat-conv-top", null, "channels-chat-conv-top");
        top.appendChild(el("span", "channels-chat-conv-kind", label));
        top.appendChild(el("span", "channels-chat-conv-id", idText ? idText + "…" : "—"));
        top.appendChild(el("span", "channels-chat-conv-count", String(conv.count || 0)));
        item.appendChild(top);
        var preview = String(conv.lastMessage || "").replace(/\s+/g, " ").slice(0, 24);
        item.appendChild(el("span", "channels-chat-conv-preview", preview || "(无文本)", "channels-chat-conv-preview"));
        if (conv.lastAt) {
          item.appendChild(el("span", "channels-chat-conv-time", formatTime(conv.lastAt), "channels-chat-conv-time"));
        }
        item.addEventListener("click", function () { openConversation(conv); });
        convEl.appendChild(item);
      });
      if (!chat.conversations.length) convEl.appendChild(el("div", "channels-empty-hint", "该实例还没有会话消息"));
      body.appendChild(convEl);

      var pane = el("div", "channels-chat-pane", null, "channels-chat-pane");
      pane.setAttribute("data-chat-pane", "1");
      detailEl.appendChild(body);
      detailEl.appendChild(pane);
      renderMessages();
    }

    function renderMessages() {
      var chat = state.chat;
      var pane = detailEl.querySelector('[data-chat-pane="1"]');
      if (!chat || !pane) return;
      pane.textContent = "";
      var log = el("div", "channels-chat-log", null, "channels-chat-log");
      chat.messages.forEach(function (msg) {
        log.appendChild(el("div", "channels-chat-msg", msg.text || "(空)", "channels-chat-msg"));
      });
      if (!chat.messages.length) log.appendChild(el("div", "channels-empty-hint", "点左侧会话查看历史，或等待新消息…"));
      pane.appendChild(log);

      if (!chat.conversationKey || chat.storageOnly) return;
      var form = el("form", "channels-chat-form", null, "channels-chat-form");
      var input = el("input", "channels-chat-input", null, "channels-chat-input");
      input.type = "text";
      input.placeholder = "输入回复…";
      var send = el("button", "btn btn-primary", "发送", "channels-chat-send");
      send.type = "submit";
      form.appendChild(input);
      form.appendChild(send);
      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var text = input.value.trim();
        if (!text) return;
        window.AgentClient.call("channel.send", {
          id: chat.instanceId, conversationKey: chat.conversationKey, text: text,
          senderId: chat.senderId || "", recvType: chat.recvType || "group",
        }).then(function () {
          input.value = "";
          chat.messages.push({ text: text, eventId: null });
          renderMessages();
        }).catch(function (err) {
          if (App.reportError) App.reportError("发送失败", err);
        });
      });
      pane.appendChild(form);
    }

    function render() {
      renderList();
      renderDetail();
    }

    function reconnect(id) {
      window.AgentClient.call("channel.reconnect", { id: id }).then(function (result) {
        if (App.toast) App.toast(result && result.ok ? "已连接" : "仍无法连接：" + ((result && result.error) || "未知原因"));
        return refresh();
      }).catch(function (err) {
        if (App.reportError) App.reportError("连接失败", err);
      });
    }

    function disconnect(id) {
      window.AgentClient.call("channel.disconnect", { id: id }).then(function () {
        if (App.toast) App.toast("已断开连接");
        return refresh();
      }).catch(function (err) {
        if (App.reportError) App.reportError("断开失败", err);
      });
    }

    function refresh() {
      loadAgents();
      window.AgentClient.call("channel.serviceInfo", {}).then(function (info) {
        state.serviceInfo = info;
        render();
      }).catch(function (err) {
        if (App.reportError) App.reportError("读取 service 信息失败", err);
      });
      window.AgentClient.call("channel.list", {}).then(function (rows) {
        applySnapshot(rows);
      }).catch(function (err) {
        if (App.reportError) App.reportError("刷新通道状态", err);
      });
    }

    if (refreshBtn) refreshBtn.addEventListener("click", refresh);
    window.addEventListener("beforeunload", function () { closeChat(); });

    App.channelsUI = {
      onViewChange: function (name) { if (name === "channels") refresh(); else closeChat(); },
      refresh: refresh,
    };
    render();
  };
})();
