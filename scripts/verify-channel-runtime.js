#!/usr/bin/env node
"use strict";

// Consumer-side HTTP/SSE contract verification.
//
// The channel service owns the platform driver and history; this script only
// verifies the boundary the agent core depends on: a real listener reads frames
// from /messages/subscribe over HTTP, and a real ACK POSTs back to /proactive.
// The service role is a minimal HTTP stand-in (test/channels/fake-service.js).
// No platform credentials or sqlite files are touched.

import { createFakeService } from "../test/channels/fake-service.js";
import { createChannelListener } from "../lib/channel-listen/index.js";

const INSTANCE = "verify-instance";

function message(overrides = {}) {
  return {
    type: "message",
    instanceId: INSTANCE,
    conversationKey: "verify-chat",
    eventId: "verify-1",
    senderId: "verify-user",
    messages: [{ role: "user", content: "hello over HTTP" }],
    ...overrides,
  };
}

async function main() {
  const service = createFakeService();
  const addr = await service.listen();
  console.log(`[verify] fake channel service on ${addr.url}`);

  const received = [];
  const listener = createChannelListener({
    endpoint: addr.url,
    instanceId: INSTANCE,
    onMessage: async (m) => {
      received.push(m);
      await fetch(`${addr.url}/proactive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instanceId: INSTANCE,
          conversationKey: m.conversationKey,
          text: "",
          status: "ack",
          ackEventId: m.eventId,
        }),
      });
    },
    schedule: () => {}, // no reconnect loop in a verification run
    log: (line) => console.log(`[verify] listener: ${line}`),
  });
  listener.start();

  const deadline = Date.now() + 2000;
  while (service.subscriberCount() === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  service.publish(message());
  while (received.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  while (service.sent.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const ok = received.length === 1
    && received[0].eventId === "verify-1"
    && service.sent.length === 1
    && service.sent[0].ackEventId === "verify-1"
    && service.sent[0].status === "ack";
  console.log(`[verify] received=${received.length} acks=${service.sent.length}`);

  listener.stop();
  await service.close();

  if (!ok) {
    console.error("[verify] FAIL: message/ACK did not cross the HTTP/SSE boundary");
    process.exit(1);
  }
  console.log("[verify] PASS: message + ACK crossed the boundary over real HTTP/SSE");
}

main().catch((err) => {
  console.error(`[verify] ERROR: ${(err && err.stack) || err}`);
  process.exit(1);
});
