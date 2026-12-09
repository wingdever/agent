"use strict";

// Manual-mode channel chat: list conversations, read history, send a message,
// and stream inbound messages to the UI without running an agent turn.
// All calls target the instance's channel-service over HTTP/SSE.

import { createChannelListener } from "./../../../lib/channel-listen/index.js";
import { sendToChannel } from "./../../../lib/channel-send/index.js";
import { consumerToken } from "./../../../lib/channel-service/mode.js";

const anyId = { oneOf: [{ type: "string" }, { type: "number" }] };
const byId = {
  type: "object",
  properties: { id: anyId },
  required: ["id"],
  additionalProperties: false,
};
const historyParams = {
  type: "object",
  properties: { id: anyId, conversationKey: { type: "string" } },
  required: ["id", "conversationKey"],
  additionalProperties: false,
};
const sendParams = {
  type: "object",
  properties: {
    id: anyId,
    conversationKey: { type: "string" },
    text: { type: "string" },
    senderId: { type: "string" },
    recvType: { type: "string", enum: ["user", "group"] },
  },
  required: ["id", "conversationKey", "text"],
  additionalProperties: false,
};

function targetFor(core, id) {
  const key = String(id);
  const entry = core && core.channelServices && core.channelServices.get(key);
  if (!entry || !entry.endpoint) throw new Error(`channel "${key}" is not connected`);
  const token = consumerToken();
  return {
    endpoint: String(entry.endpoint).replace(/\/+$/, ""),
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    token,
  };
}

export default function defineChannelChatCommands(rpc) {
  rpc.define({
    name: "channel.conversations",
    params: byId,
    handler: async (core, value) => {
      const target = targetFor(core, value.id);
      const url = `${target.endpoint}/conversations?instanceId=${encodeURIComponent(String(value.id))}`;
      const res = await fetch(url, { headers: target.headers });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) throw new Error(body.error || `http ${res.status}`);
      return body.rows || [];
    },
  });

  rpc.define({
    name: "channel.history",
    params: historyParams,
    handler: async (core, value) => {
      const target = targetFor(core, value.id);
      const url = `${target.endpoint}/history?instanceId=${encodeURIComponent(String(value.id))}`
        + `&conversationKey=${encodeURIComponent(value.conversationKey)}`;
      const res = await fetch(url, { headers: target.headers });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) throw new Error(body.error || `http ${res.status}`);
      return body.rows || [];
    },
  });

  rpc.define({
    name: "channel.send",
    params: sendParams,
    handler: async (core, value) => {
      const target = targetFor(core, value.id);
      const text = String(value.text || "").trim();
      if (!text) throw new Error("text must not be empty");
      return sendToChannel({
        endpoint: target.endpoint,
        instanceId: String(value.id),
        conversationKey: value.conversationKey,
        senderId: value.senderId || "",
        recvType: value.recvType || "group",
        text,
        token: target.token,
      });
    },
  });

  // Streaming: forward inbound frames to the UI. The message is ACKed
  // immediately so the service does not replay it — manual mode never runs a
  // turn, the human answers through channel.send.
  rpc.define({
    name: "channel.subscribe",
    params: byId,
    streaming: true,
    handler: (core, value, { onEvent, onCancel }) => new Promise((resolve, reject) => {
      const id = String(value.id);
      let target;
      try { target = targetFor(core, id); } catch (err) { reject(err); return; }
      // Runtime connection state is the source of truth here (the launcher's
      // connection manager writes it when the user disconnects).
      const entry = core.channelServices.get(id);
      if (entry && entry.connected === false) {
        reject(new Error(`channel "${id}" is disconnected; connect it first`));
        return;
      }
      let listener = null;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (listener) listener.stop();
        resolve(null);
      };
      onCancel(finish);
      listener = createChannelListener({
        endpoint: target.endpoint,
        instanceId: id,
        headers: target.headers,
        log: () => {},
        onMessage: async (message) => {
          if (done) return;
          // ACK immediately: manual mode only shows the message in the UI.
          // A bare ACK carries no text, so post it directly (sendToChannel
          // requires text unless status is "failed").
          await fetch(`${target.endpoint}/proactive`, {
            method: "POST",
            headers: Object.assign({ "Content-Type": "application/json" }, target.headers),
            body: JSON.stringify({
              instanceId: id,
              conversationKey: message.conversationKey,
              text: "",
              status: "ack",
              ackEventId: message.eventId,
            }),
          }).catch(() => {});
          onEvent({ type: "message", message });
        },
      }).start();
    }),
  });
}

export { targetFor };
