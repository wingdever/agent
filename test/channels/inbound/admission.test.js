"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import { createAdmission } from "../../../channels/inbound/admission.js";
import { createDedupe } from "../../../channels/inbound/dedupe.js";

function message(overrides = {}) {
  return {
    eventId: "e1",
    conversationKey: "c1",
    type: "feishu",
    instanceId: "bot",
    ...overrides,
  };
}

test("a valid event gets a stable session id and passes through", () => {
  const admission = createAdmission();
  const decision = admission.admit(message());
  assert.equal(decision.accepted, true);
  assert.match(decision.sessionId, /^ch:feishu:bot:c1$/);
  assert.equal(decision.message.sessionId, decision.sessionId);
});

test("an explicit session id wins over the namespace default", () => {
  const admission = createAdmission();
  const decision = admission.admit(message({ sessionId: "custom" }));
  assert.equal(decision.sessionId, "custom");
});

test("dedupe rejects a repeated event id", () => {
  const admission = createAdmission({ dedupe: createDedupe({ capacity: 4 }) });
  assert.equal(admission.admit(message()).accepted, true);
  assert.deepEqual(admission.admit(message()), { accepted: false, reason: "duplicate" });
});

test("a policy refusal does not consume the event id", () => {
  const dedupe = createDedupe({ capacity: 4 });
  let allow = false;
  const admission = createAdmission({ dedupe, policy: () => allow });
  assert.deepEqual(admission.admit(message()), { accepted: false, reason: "policy" });
  allow = true;
  assert.equal(admission.admit(message()).accepted, true);
});

test("malformed events are refused before any policy sees them", () => {
  const admission = createAdmission();
  assert.throws(() => admission.admit(null), /message object/);
  assert.throws(() => admission.admit(message({ eventId: "" })), /requires eventId/);
  assert.throws(() => admission.admit(message({ conversationKey: "" })), /requires conversationKey/);
});
