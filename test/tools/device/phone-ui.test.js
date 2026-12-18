"use strict";

// phone_ui_view / phone_ui_act over the device.ui grant, with a fake
// device-link manager standing in for the phone.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTools } from "../../../core/tools/registry.js";
import { createToolGrants } from "../../../core/policy/index.js";
import { renderUi, CUT } from "../../../tools/device/lib/render.js";

const TREE = {
  screen: {
    page: "agents-tab", title: "智能体", busy: false,
    layers: ["page", "modal:permission"], actions: ["back"],
  },
  ui: {
    id: "root", name: "root",
    children: [
      {
        id: "page", name: "page", type: "layer", covered: true,
        children: [
          { id: "page/agents-tab/agent-grid/agent-card[translator]", name: "agent-card", type: "button", text: "中英翻译" },
          { id: "page/agents-tab/agent-grid/session[23]", name: "session", text: "kept key" },
        ],
      },
      {
        id: "modal:permission", name: "modal:permission", type: "layer",
        children: [
          { id: "modal:permission/perm-allow-btn", name: "perm-allow-btn", type: "button", text: "允许", protected: true },
          { id: "modal:permission/api-key", name: "api-key", type: "edit", secret: true, actions: ["setText"] },
        ],
      },
    ],
  },
};

function fakeLink({ connected = false } = {}) {
  const calls = [];
  let isConnected = connected;
  return {
    calls,
    status: () => ({ connected: isConnected }),
    connect: async () => { calls.push(["connect"]); isConnected = true; },
    call: async (fn, params) => {
      calls.push([fn, params]);
      if (fn === "device.ui.act" && params.nodeId === "page/nope") throw new Error("node not found: page/nope");
      if (fn === "device.ui.text") {
        return { nodeId: params.nodeId, name: "content", type: "container", text: "第一行\n第二行", length: 7, truncated: false };
      }
      return fn === "device.ui.act" ? { ok: true, settled: params.waitMs !== 1, ...TREE } : { ...TREE, enabled: true };
    },
  };
}

async function tools() {
  const map = await loadTools();
  return { view: map.get("phone_ui_view"), act: map.get("phone_ui_act") };
}

function execFor(tool, link) {
  return { capabilities: createToolGrants({ requires: tool.requires, runtime: { deviceLink: link } }) };
}

test("phone UI tools load in the device group with the device.ui grant", async () => {
  const { view, act } = await tools();
  assert.equal(view.group, "device");
  assert.equal(view.mode, "read");
  assert.equal(act.mode, "write");
  assert.deepEqual(view.requires, ["device.ui"]);
  assert.deepEqual(act.requires, ["device.ui"]);
});

test("the device.ui grant exposes only the UI commands and connects on first use", async () => {
  const link = fakeLink();
  const grant = createToolGrants({ requires: ["device.ui"], runtime: { deviceLink: link } })["device.ui"];
  assert.deepEqual(Object.keys(grant).sort(), ["act", "status", "text", "tree"]);
  await grant.tree({});
  await grant.tree({});
  assert.deepEqual(link.calls.map((c) => c[0]), ["connect", "device.ui.tree", "device.ui.tree"]);
});

test("without device-link the grant is absent and the tool says so", async () => {
  const { view } = await tools();
  const exec = { capabilities: createToolGrants({ requires: view.requires, runtime: {} }) };
  await assert.rejects(view.run({}, exec), /device-link is not available/);
});

test("phone_ui_act forwards the action and reports an unsettled screen", async () => {
  const { act } = await tools();
  const link = fakeLink({ connected: true });
  const out = await act.run({ node_id: "screen", action: "back", wait_ms: 1 }, execFor(act, link));
  assert.deepEqual(link.calls[0], ["device.ui.act", { nodeId: "screen", action: "back", waitMs: 1 }]);
  assert.match(out.text, /^DONE: back on screen — screen was still changing/);
  assert.equal(out.meta.settled, false);
  await assert.rejects(act.run({ node_id: "page/nope", action: "click" }, execFor(act, link)), /node not found/);
  await assert.rejects(act.run({ action: "click" }, execFor(act, link)), /node_id is required/);
});

test("rendering keeps keys, marks covered/protected/secret, and ids only on actionable nodes", () => {
  const text = renderUi(TREE);
  assert.match(text, /^SCREEN agents-tab "智能体" · busy=no · layers: page › modal:permission/);
  assert.match(text, /GLOBAL \(node_id "screen"\): back/);
  assert.match(text, /page layer \{covered: no actions\}/);
  assert.match(text, /\n  session\[23\] "kept key"/);
  assert.match(text, /perm-allow-btn button "允许" \{protected: user only\}/);
  assert.match(text, /\[modal:permission\/api-key\] edit \{secret: value hidden\} → setText/);
  assert.doesNotMatch(text, /\[page\/agents-tab/);
});

test("phone_ui_view with node_id reads one node's whole text, line breaks kept", async () => {
  const { view } = await tools();
  const link = fakeLink({ connected: true });
  const out = await view.run({ node_id: " page/chat-page/message-list/assistant[3]/content ", max_chars: 500 }, execFor(view, link));
  assert.deepEqual(link.calls.at(-1), ["device.ui.text", { nodeId: "page/chat-page/message-list/assistant[3]/content", maxChars: 500 }]);
  assert.equal(out.text, "TEXT of page/chat-page/message-list/assistant[3]/content (container, 7 chars)\n第一行\n第二行");
  assert.equal(out.meta.operation, "text");
});

test("cut text shows its full id so the model can read it", () => {
  const text = renderUi({
    screen: { page: "chat-page", layers: ["page"] },
    ui: { id: "root", name: "root", children: [{ id: "page", name: "page", type: "layer", children: [
      { id: "page/chat-page/message-list/assistant[3]/content", name: "content", text: "开头…", cut: true },
      { id: "page/chat-page/message-list/assistant[5]/content", name: "content", text: "长".repeat(400) },
      { id: "page/chat-page/message-list/user[4]/content", name: "content", text: "短" },
    ] }] },
  });
  assert.match(text, new RegExp(`\\[page/chat-page/message-list/assistant\\[3\\]/content\\] "开头…" \\{${CUT}\\}`));
  assert.match(text, /\[page\/chat-page\/message-list\/assistant\[5\]\/content\]/);
  assert.match(text, /\n  content "短"/);
});
