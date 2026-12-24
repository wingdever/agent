"use strict";
// remote-access：手机经网络远程使用本机 agent（agent-specs docs/v2/remote/auth.md，
// docs/runtime/remote-access.md）。侧栏放开关与状态，主区放地址、主机指纹、
// 「添加手机」二维码与已配对手机列表；另在任何视图下弹出"允许设备连接？"。
// 依赖 window.AgentClient（api.js）、App.showModal（state.js）与 vendor/qrcode.js。
(function () {
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    attrs = attrs || {};
    for (var k in attrs) {
      if (!Object.prototype.hasOwnProperty.call(attrs, k) || attrs[k] == null) continue;
      var v = attrs[k];
      if (k === "className") e.className = v;
      else if (k === "dataset") { for (var d in v) e.setAttribute("data-" + d, v[d]); }
      else if (k === "onclick") e.addEventListener("click", v);
      else if (k === "onchange") e.addEventListener("change", v);
      else if (k === "html") e.innerHTML = v;
      else if (k === "checked") e.checked = !!v;
      else e.setAttribute(k, v);
    }
    (Array.isArray(children) ? children : [children]).forEach(function (c) {
      if (c == null) return;
      e.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    });
    return e;
  }

  function call(fn, params) { return window.AgentClient.call(fn, params || {}); }
  function toast(msg) {
    if (window.App && window.App.toast) window.App.toast(msg);
    else console.log("[remote] " + msg);
  }
  function errText(e) { return (e && e.message) || String(e); }

  // Agent's timestamp form: UTC "YYYY-MM-DD HH:mm:ss.fff".
  function parseTime(text) {
    var ms = Date.parse(String(text || "").replace(" ", "T") + "Z");
    return isNaN(ms) ? 0 : ms;
  }
  function localTime(text) {
    var ms = parseTime(text);
    return ms ? new Date(ms).toLocaleString() : "—";
  }
  function shortFingerprint(fp) {
    var bare = String(fp || "").replace(/^SHA256:/, "");
    return "SHA256:" + bare.slice(0, 6) + "…" + bare.slice(-6);
  }

  var S = { status: null, qr: null, busy: false, asking: {}, knownDevices: null };
  var POLL_MS = 3000;

  async function loadStatus() {
    try { S.status = await call("remote.status"); }
    catch (e) { S.status = null; }
    return S.status;
  }

  // ---- panel ----

  function renderSidebar() {
    if (!window.App || !window.App.mountAndroidSidebarPage) return;
    var st = S.status;
    var enabled = !!(st && st.enabled);
    var btn = el("button", {
      className: "think-switch" + (enabled ? " active" : ""),
      dataset: { name: "remote-toggle" },
      onclick: function () { if (!S.busy) setEnabled(!enabled); },
    }, "远程访问");
    if (S.busy) btn.disabled = true;
    var status = !st ? "读取状态失败"
      : enabled ? "已开启 · " + (st.url || "—")
      : "已关闭";
    window.App.mountAndroidSidebarPage("remote", el("div", { className: "android-sidebar-content" }, [
      btn,
      el("div", { className: "android-sidebar-status", title: status }, status),
    ]));
  }

  function renderMain() {
    var root = document.getElementById("remoteAccess");
    if (!root) return;
    root.innerHTML = "";
    var st = S.status;
    var enabled = !!(st && st.enabled);

    if (!st) {
      root.appendChild(el("div", { className: "remote-hint" }, "读取远程访问状态失败。"));
      return;
    }
    if (!enabled) {
      root.appendChild(el("div", { className: "remote-hint" },
        "开启后，同一网络下的手机扫码配对一次，就能远程使用这里的 agent；手机用自己的密钥认证，不用密码。"));
      if (st.devices.length) root.appendChild(renderDevices(st.devices));
      return;
    }

    root.appendChild(el("div", { className: "remote-meta" }, [
      el("div", null, ["地址 ", el("code", null, st.url || "—")]),
      el("div", { title: st.host.fingerprint }, ["主机指纹 ", el("code", null, st.host.fingerprint)]),
    ]));

    if (S.qr && st.pairing) root.appendChild(renderQr());
    else {
      S.qr = null;
      root.appendChild(el("div", { className: "remote-actions" }, [
        el("button", { className: "primary", dataset: { name: "remote-add-phone" }, onclick: startPairing }, "添加手机"),
        el("span", { className: "remote-hint-inline" }, "也可在手机上手动输入地址，再由这里允许。"),
      ]));
    }
    root.appendChild(renderDevices(st.devices));
  }

  function render() {
    renderSidebar();
    renderMain();
  }

  function renderQr() {
    var text = JSON.stringify(S.qr);
    var svg = "";
    try {
      var qr = window.qrcode(0, "M");
      qr.addData(text);
      qr.make();
      svg = qr.createSvgTag({ cellSize: 5, margin: 4, scalable: true });
    } catch (e) { svg = ""; }
    var left = Math.max(0, Math.round((parseTime(S.status.pairing.expires_at) - Date.now()) / 1000));
    return el("div", { className: "remote-qr", dataset: { name: "remote-qr" } }, [
      el("div", { className: "remote-qr-code", html: svg }),
      el("div", { className: "remote-qr-side" }, [
        el("div", { className: "remote-qr-title" }, "用手机扫码"),
        el("ol", null, [
          el("li", null, "打开手机上的 mobile-agent"),
          el("li", null, "侧栏底部的扫码按钮，或 设置 › 连接 › 电脑 › 扫码添加"),
          el("li", null, "对准这个二维码"),
        ]),
        el("div", { className: "remote-qr-code-text" }, ["配对码 ", el("code", null, S.qr.code), "，", el("span", { className: "remote-countdown" }, left + " 秒"), "内有效，只能用一次"]),
        el("button", { dataset: { name: "remote-qr-cancel" }, onclick: function () { S.qr = null; render(); } }, "收起"),
      ]),
    ]);
  }

  function renderDevices(devices) {
    var box = el("div", { className: "remote-devices", dataset: { name: "remote-devices" } }, [
      el("div", { className: "remote-subtitle" }, "已配对的手机（" + devices.length + "）"),
    ]);
    if (!devices.length) {
      box.appendChild(el("div", { className: "remote-hint" }, "还没有配对的手机。"));
      return box;
    }
    devices.forEach(function (d) {
      box.appendChild(el("div", { className: "remote-device", dataset: { name: "remote-device" } }, [
        el("div", { className: "remote-device-main" }, [
          el("div", { className: "remote-device-name" }, d.name),
          el("div", { className: "remote-device-meta", title: d.fingerprint },
            shortFingerprint(d.fingerprint) + " · 添加于 " + localTime(d.added_at) + " · 最近连接 " + localTime(d.last_seen_at)),
        ]),
        el("button", { className: "danger", dataset: { name: "remote-revoke" }, onclick: function () { revoke(d); } }, "移除"),
      ]));
    });
    return box;
  }

  // ---- actions ----

  async function setEnabled(on) {
    S.busy = true; render();
    try {
      S.status = await call("remote.setEnabled", { payload: { enabled: on } });
      toast(on ? "远程访问已开启" : "远程访问已关闭");
    } catch (e) {
      toast((on ? "开启失败：" : "关闭失败：") + errText(e));
      await loadStatus();
    }
    S.busy = false; S.qr = null;
    render();
  }

  async function startPairing() {
    try {
      S.qr = await call("remote.pairing.start");
      S.knownDevices = (S.status.devices || []).map(function (d) { return d.fingerprint; });
      await loadStatus();
      render();
    } catch (e) { toast("无法生成二维码：" + errText(e)); }
  }

  async function revoke(device) {
    var ok = await window.App.showModal({
      kind: "confirm", title: "移除手机",
      message: "移除「" + device.name + "」后它不能再连接，需要重新配对。",
      okText: "移除", cancelText: "取消",
    });
    if (!ok) return;
    try {
      await call("remote.revoke", { payload: { fingerprint: device.fingerprint } });
      toast("已移除 " + device.name);
    } catch (e) { toast("移除失败：" + errText(e)); }
    await loadStatus();
    render();
  }

  // A phone that typed the address waits for this answer (120 s on the agent side).
  async function ask(request) {
    if (S.asking[request.fingerprint]) return;
    S.asking[request.fingerprint] = true;
    var allow = await window.App.showModal({
      kind: "confirm", title: "允许设备连接？",
      message: "「" + request.name + "」请求远程使用这里的 agent。\n设备指纹 " + request.fingerprint +
        "\n允许后它能以你的身份发消息、运行工具；可随时在 设备 › 远程访问 移除。",
      okText: "允许", cancelText: "拒绝",
    });
    try {
      await call("remote.pairing.answer", { payload: { fingerprint: request.fingerprint, allow: !!allow } });
      toast(allow ? "已允许 " + request.name : "已拒绝 " + request.name);
    } catch (e) { toast("请求已过期：" + errText(e)); }
    delete S.asking[request.fingerprint];
    await loadStatus();
    if (onPage()) render();
  }

  function onPage() {
    var page = document.getElementById("androidPage");
    return !!(page && !page.hidden);
  }

  // While on: new pairing requests from any view, and the QR panel's progress.
  async function poll() {
    if (!S.status || !S.status.enabled) return;
    var before = S.status;
    var st = await loadStatus();
    if (!st) return;
    (st.pending || []).forEach(ask);
    if (S.qr && S.knownDevices) {
      var added = (st.devices || []).filter(function (d) { return S.knownDevices.indexOf(d.fingerprint) < 0; });
      if (added.length) {
        S.qr = null; S.knownDevices = null;
        toast("已配对 " + added.map(function (d) { return d.name; }).join("、"));
      }
    }
    if (onPage()) {
      if (S.qr && st.pairing) {
        // Only the countdown moves: update it without rebuilding the QR.
        var node = document.querySelector("#remoteAccess .remote-countdown");
        if (node) node.textContent = Math.max(0, Math.round((parseTime(st.pairing.expires_at) - Date.now()) / 1000)) + " 秒";
      } else if (JSON.stringify(before) !== JSON.stringify(st) || S.qr) render();
    }
  }

  var App = (window.App = window.App || {});
  App.initRemoteUI = function initRemoteUI() {
    loadStatus().then(function () { if (onPage()) render(); });
    setInterval(function () { poll().catch(function () {}); }, POLL_MS);
  };
  App.remoteUI = {
    onViewChange: function (name) {
      if (name === "android") loadStatus().then(render);
    },
  };
})();
