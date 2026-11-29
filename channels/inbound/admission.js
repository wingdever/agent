"use strict";

// Inbound admission: the narrow gate between a platform event and a turn.
//
// The pipeline owns queueing and projection; this module owns the decision
// "does this event become work at all". The default policy accepts every valid
// event, so extraction is behavior-neutral. A channel that needs allowlists,
// mention rules or rate limits passes a policy function without touching the
// lifecycle manager or the queue.

import { sessionIdFor } from "./../session-namespace.js";

export function createAdmission({ dedupe = null, policy = null } = {}) {
  if (policy !== null && typeof policy !== "function") {
    throw new TypeError("admission policy must be a function or null");
  }

  /**
   * @param {Object} message
   * @returns {{accepted: boolean, reason?: string, sessionId?: string, message?: Object}}
   */
  function admit(message) {
    if (!message || typeof message !== "object") throw new TypeError("handle requires a message object");
    if (!message.eventId) throw new TypeError("inbound message requires eventId");
    if (!message.conversationKey) throw new TypeError("inbound message requires conversationKey");

    // Policy runs before dedupe: a refused event must not consume its id, so a
    // later configuration change can still admit a platform retry.
    if (policy && policy(message) === false) {
      return { accepted: false, reason: "policy" };
    }
    if (dedupe && !dedupe.claim(message.eventId)) {
      return { accepted: false, reason: "duplicate" };
    }

    const sessionId = message.sessionId || sessionIdFor(message);
    return {
      accepted: true,
      sessionId,
      message: { ...message, sessionId },
    };
  }

  return { admit };
}

export default { createAdmission };
