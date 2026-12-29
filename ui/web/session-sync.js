// Multi-UI session sync: list changes are subscribed only while the session
// list is visible; the open session is subscribed only while it is open.
(function () {
  var LIST_DWELL_MS = 1000;
  var listCancel = null;
  var sessionCancel = null;
  var currentSessionId = null;
  var listDwell = null;
  var listRetry = null;
  var sessionRetry = null;
  var listAttempt = 0;
  var sessionAttempt = 0;

  function cancel(call) {
    if (call && window.AgentClient.cancel && call.callId) window.AgentClient.cancel(call.callId);
  }

  function clearTimer(timer) {
    if (timer) clearTimeout(timer);
    return null;
  }

  function isViewingList() {
    return App.currentView === "chat" && App.sidebar && !App.sidebar.classList.contains("collapsed");
  }

  function cachedRows(session) {
    if (!session || session.id == null) return [];
    var cache = App.sessionListCache || {};
    return cache[session.workspace_id] || [];
  }

  function listChanged(session) {
    if (!session || session.id == null) return false;
    var old = null;
    cachedRows(session).forEach(function (row) { if (String(row.id) === String(session.id)) old = row; });
    if (session.deleted_at != null) return !!old;
    if (!old) return true;
    return String(old.updated_at) !== String(session.updated_at)
      || String(old.name) !== String(session.name)
      || String(old.workspace_id) !== String(session.workspace_id)
      || String(old.deleted_at || "") !== String(session.deleted_at || "")
      || String(old.discarded_at || "") !== String(session.discarded_at || "");
  }

  function refreshAllSessionLists() {
    if (!App.loadSessions) return;
    Array.prototype.forEach.call(document.querySelectorAll(".workspace-item"), function (item) {
      var list = item.querySelector(".session-list");
      if (list) App.loadSessions(item.getAttribute("data-id"), list, item.getAttribute("data-agent-id") || "");
    });
  }

  function onEvent(evt) {
    if (!evt || !evt.type) return;
    listAttempt = 0;
    sessionAttempt = 0;
    if (evt.type === "session.upsert") {
      if (isViewingList() && listChanged(evt.session) && App.applySessionUpsert) {
        App.applySessionUpsert(evt.session);
      }
      return;
    }
    if (evt.type === "sync-snapshot") {
      if (evt.session_id != null && String(App.currentSessionId) !== String(evt.session_id)) return;
      if (App.currentSessionId != null && App.renderSessionMessages) {
        App.renderSessionMessages(App.currentSessionId);
      }
      return;
    }
    if (App.onChatEvent) App.onChatEvent(evt);
  }

  function connectList() {
    var call = window.AgentClient.call("session.subscribe", {}, onEvent);
    listCancel = call;
    refreshAllSessionLists(); // baseline after subscribe, then incremental only
    call.catch(function () {}).then(function () {
      if (listCancel !== call || !isViewingList()) return;
      listCancel = null;
      listRetry = clearTimer(listRetry);
      var delay = Math.min(8000, 500 * Math.pow(2, listAttempt++));
      listRetry = setTimeout(function () {
        listRetry = null;
        if (isViewingList()) connectList();
      }, delay);
    });
  }

  function connectSession(id, initial) {
    var handler = function (evt) {
      if (evt && evt.type === "sync-snapshot") {
        evt.session_id = id;
        if (initial) { initial = false; return; }
      }
      onEvent(evt);
    };
    var call = window.AgentClient.call("session.subscribe", { session_id: id }, handler);
    sessionCancel = call;
    call.catch(function () {}).then(function () {
      if (sessionCancel !== call) return;
      sessionCancel = null;
      sessionRetry = clearTimer(sessionRetry);
      var delay = Math.min(8000, 500 * Math.pow(2, sessionAttempt++));
      sessionRetry = setTimeout(function () {
        sessionRetry = null;
        if (String(currentSessionId) === String(id)) connectSession(id, false);
      }, delay);
    });
  }

  function updateListSubscription() {
    if (isViewingList()) {
      if (!listCancel && !listRetry && !listDwell) {
        listDwell = setTimeout(function () {
          listDwell = null;
          if (isViewingList() && !listCancel && !listRetry) {
            listAttempt = 0;
            connectList();
          }
        }, LIST_DWELL_MS);
      }
    } else {
      listDwell = clearTimer(listDwell);
      cancel(listCancel);
      listCancel = null;
      listRetry = clearTimer(listRetry);
      listAttempt = 0;
    }
  }

  function setSession(sessionId) {
    cancel(sessionCancel);
    sessionCancel = null;
    sessionRetry = clearTimer(sessionRetry);
    sessionAttempt = 0;
    currentSessionId = sessionId;
    if (sessionId == null) return;
    connectSession(sessionId, true);
  }

  App.initSessionSync = function initSessionSync() {
    if (App.sessionSync) return;
    App.sessionSync = { setSession: setSession, updateListSubscription: updateListSubscription };
    updateListSubscription();
  };

  App.stopSessionTurn = function stopSessionTurn(sessionId) {
    return window.AgentClient.call("chat.stop", { payload: { session_id: sessionId } });
  };
})();
