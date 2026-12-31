// 浏览器/Electron 通用客户端：默认 HTTP(SSE)，若 preload 提供了 ipc 桥则优先用 ipc
(function () {
  var PAGE_ORIGIN = (location.protocol === "http:" || location.protocol === "https:") ? location.origin : "";
  var BASE = window.AGENT_API_BASE || PAGE_ORIGIN || "http://127.0.0.1:18765";
  var UI_ID = Math.random().toString(36).slice(2) + Date.now().toString(36);
  // The HTTP transport admits pages only with a token (see core/transports/http.js);
  // the Electron preload hands the per-launch one over.
  var UI_TOKEN = (window.agentHttpAuth && window.agentHttpAuth.token) || "";

  function httpClient() {
    var controllers = {};
    return {
      name: "http",
      listFunctions: function () {
        return this.call("tools.list", {}, function () {});
      },
      cancel: function (callId) {
        var controller = controllers[callId];
        if (controller) controller.abort();
      },
      call: function (fn, params, onEvent) {
        var callId = Math.random().toString(36).slice(2);
        var controller = new AbortController();
        controllers[callId] = controller;
        var promise = fetch(BASE + "/api/call", {
          method: "POST",
          credentials: "same-origin",
          headers: UI_TOKEN
            ? { "Content-Type": "application/json", "X-Agent-Token": UI_TOKEN }
            : { "Content-Type": "application/json" },
          body: JSON.stringify({ fn: fn, params: params || {}, callId: callId, uiId: UI_ID }),
          signal: controller.signal,
        }).then(function (res) {
          if (res.status === 401 && PAGE_ORIGIN && !UI_TOKEN) {
            window.location.href = "/login";
            throw new Error("unauthorized");
          }
          var ct = res.headers.get("content-type") || "";
          if (ct.indexOf("text/event-stream") !== -1) {
            var reader = res.body.getReader();
            var dec = new TextDecoder();
            var buf = "";
            var result;
            function pump() {
              return reader.read().then(function (r) {
                if (r.done) return;
                buf += dec.decode(r.value, { stream: true });
                var i;
                while ((i = buf.indexOf("\n\n")) !== -1) {
                  var block = buf.slice(0, i);
                  buf = buf.slice(i + 2);
                  var line = block.split("\n").filter(function (l) { return l.indexOf("data:") === 0; })[0];
                  if (!line) continue;
                  var data = line.slice(5).trim();
                  if (data === "[DONE]") continue;
                  try {
                    var evt = JSON.parse(data);
                    if (evt.type === "result") result = evt.result;
                    if (onEvent) onEvent(evt);
                  } catch (e) {}
                }
                return pump();
              });
            }
            // SSE 请求（chat / compact）：流结束后把 result 事件（若有）返回；
            // chat 没有 result 事件，保持原来的 undefined 行为。
            return pump().then(function () { return result; });
          }
          return res.json();
        });
        function cleanup() { delete controllers[callId]; }
        promise.then(cleanup, cleanup);
        promise.callId = callId;
        return promise;
      },
    };
  }

  // 纯 web / http 模式：用隐藏的 <input webkitdirectory> 充当文件夹选择器
  function webkitFolderSelect() {
    return new Promise(function (resolve) {
      var input = document.createElement("input");
      input.type = "file";
      input.webkitdirectory = true;
      input.style.display = "none";
      input.addEventListener("change", function () {
        var files = input.files || [];
        var name = "";
        if (files.length && files[0].webkitRelativePath) name = files[0].webkitRelativePath.split("/")[0];
        else if (files.length) name = files[0].name;
        resolve(name || null);
        if (input.parentNode) input.parentNode.removeChild(input);
      });
      document.body.appendChild(input);
      input.click();
    });
  }

  // 若页面由 Electron ipc 模式加载，window.agentBridge 已存在
  var base = window.agentBridge || httpClient();
  var rawCall = base.call.bind(base);

  // Management commands may return a server-issued challenge instead of
  // executing. Keep the confirmation out of feature code: every caller gets the
  // final result, and only this adapter knows how to consume a challenge.
  function confirmationMessage(result) {
    var preview = result.preview || {};
    var body = JSON.stringify(preview.params || preview, null, 2);
    return "执行管理命令 " + (result.command || "") + "？\n\n" + body;
  }

  // 管理命令确认走页面内 modal：window.confirm 在 Electron 下会弹原生 GTK 对话框，
  // 其销毁时 Chromium/GTK 会打出 GLib-GObject "has no handler with id" 告警。
  // api.js 在 state.js 之前加载，uiConfirm 必须调用时再取，不能在此缓存。
  window.controlConfirm = function controlConfirm(result) {
    return window.App.uiConfirm(confirmationMessage(result));
  };

  function confirmControl(result) {
    return Promise.resolve(window.controlConfirm(result));
  }

  function callWithControlConfirm(fn, params, onEvent) {
    var raw = rawCall(fn, params, onEvent);
    var promise = raw.then(function (result) {
      if (!result || result.status !== "confirmation_required" || !result.confirmationId || fn === "control.confirm") {
        return result;
      }
      return confirmControl(result).then(function (approved) {
        if (!approved) throw new Error("user denied the management command");
        return rawCall("control.confirm", { confirmationId: result.confirmationId }, onEvent);
      });
    });
    promise.callId = raw.callId;
    return promise;
  }

  window.AgentClient = Object.assign({}, base, {
    baseUrl: window.agentBridge ? null : BASE,
    authToken: window.agentBridge ? null : UI_TOKEN,
    call: callWithControlConfirm,
    controlCatalog: function (options) {
      return callWithControlConfirm("control.catalog", options || {}, function () {});
    },
    selectFolder: (window.agentBridge && window.agentBridge.selectFolder) || webkitFolderSelect,
  });
})();
 