"use strict";

import test from "node:test";
import assert from "node:assert/strict";

import { createFakeService } from "./fake-service.js";
import channelSendNode from "../../core/loops/nodes/channel-send/run.js";

test("channel-send node POSTs the model answer to the channel service /proactive", async () => {
  const service = createFakeService();
  const addr = await service.listen();
  try {
    const events = [];
    const ctx = {
      channelDelivery: {
        endpoint: addr.url,
        instanceId: "qq-bot",
        conversationKey: "G1",
        recvType: "group",
        ackEventId: "in-1",
      },
      step: { response: { content: "你好，我是机器人" } },
      emit: (e) => events.push(e),
      fetchImpl: globalThis.fetch,
    };
    const result = await channelSendNode({}, ctx);
    assert.equal(result.next, "decide-next");
    assert.equal(service.sent.length, 1, "proactive was called once");
    const receipt = service.sent[0];
    assert.equal(receipt.text, "你好，我是机器人");
    assert.equal(receipt.instanceId, "qq-bot");
    assert.equal(receipt.conversationKey, "G1");
    assert.equal(receipt.ackEventId, "in-1", "the inbound event is acknowledged with the reply");
    assert.deepEqual(events.map((e) => e.phase), ["start", "done"]);
  } finally {
    await service.close();
  }
});
