"use strict";

import { encodeFrame, FrameDecoder } from "./frame.js";

const STATE = Object.freeze({
  WAIT: "wait",
  HANDSHAKE: "handshake",
  READY: "ready",
  CLOSED: "closed",
});

// A DeviceLinkSession drives one peer connection over an injected byte link.
// The link must expose send(Buffer), onData(cb), onClose(cb) and close().
// Skeleton uses an in-memory link pair; a USB bulk link is another adapter.
// Nothing here imports usb or any core subdomain.
class DeviceLinkSession {
  constructor({ link, router, protocolVersion = "1", role = "initiator", onEvent = () => {} } = {}) {
    if (!link || typeof link.send !== "function" || typeof link.onData !== "function") {
      throw new TypeError("session needs a byte link with send/onData");
    }
    if (!router || typeof router.handle !== "function") {
      throw new TypeError("session needs a router with handle()");
    }
    this.link = link;
    this.router = router;
    this.protocolVersion = protocolVersion;
    this.role = role;
    this.onEvent = onEvent;
    this.state = STATE.WAIT;
    this.decoder = new FrameDecoder();
    this.nextCallId = 1;
    this.pending = new Map();
    this.handshake = null;

    this.link.onData((chunk) => this._receive(chunk));
    this.link.onClose(() => this._onClose());
  }

  // Initiator sends hello; responder waits and answers the incoming hello.
  connect() {
    if (this.state !== STATE.WAIT) {
      return Promise.reject(new Error(`connect not allowed in state ${this.state}`));
    }
    if (this.role !== "initiator") {
      return Promise.reject(new Error("only the initiator sends hello"));
    }
    this.state = STATE.HANDSHAKE;
    return new Promise((resolve, reject) => {
      this.handshake = { resolve, reject };
      this._send({
        fn: "hello",
        params: { protocolVersion: this.protocolVersion, capabilities: this.router.capabilities() },
        callId: "__hello__",
      });
    });
  }

  // Sends a command; resolves with result, rejects with an Error on failure
  // response. Multiple calls may be in flight; responses may arrive out of order.
  call(fn, params = {}) {
    if (this.state !== STATE.READY) {
      return Promise.reject(new Error(`call not allowed in state ${this.state}`));
    }
    const callId = String(this.nextCallId++);
    return new Promise((resolve, reject) => {
      this.pending.set(callId, { resolve, reject });
      this._send({ fn, params, callId });
    });
  }

  close() {
    if (this.state === STATE.CLOSED) return;
    this._onClose();
    this.link.close();
  }

  _send(message) {
    this.link.send(encodeFrame(message));
  }

  _receive(chunk) {
    let messages;
    try {
      messages = this.decoder.feed(chunk);
    } catch (err) {
      this.onEvent({ event: "connection.state", data: { state: "closed", reason: String(err.message || err) } });
      this._transition(STATE.CLOSED);
      this.link.close();
      return;
    }
    for (const message of messages) this._dispatch(message);
  }

  _dispatch(message) {
    if (!message || typeof message !== "object") return;
    if (message.fn === "hello") return this._onHello(message);
    if (message.fn === "hello-ack") return this._onHelloAck(message);
    if (message.event === "connection.state") return this.onEvent(message);

    // A request from the peer carries fn: execute through the router and reply.
    if (typeof message.fn === "string") {
      const reply = this.router.handle(message);
      if (reply && typeof reply.then === "function") {
        reply.then((r) => this._send(r), (err) =>
          this._send({ callId: message.callId, error: String(err && err.message ? err.message : err) }));
      } else {
        this._send(reply);
      }
      return;
    }

    // Response to a command (regular or handshake) carries callId with no fn.
    const callId = message.callId === undefined ? null : String(message.callId);
    if (callId === "__hello__" && this.handshake) return this._onHandshakeResult(message);
    const pending = this.pending.get(callId);
    if (!pending) return; // late/duplicate response: ignore
    this.pending.delete(callId);
    if (Object.prototype.hasOwnProperty.call(message, "error")) {
      pending.reject(new Error(String(message.error)));
    } else {
      pending.resolve(message.result);
    }
  }

  _onHello(message) {
    const params = message.params || {};
    const compatible = params.protocolVersion === this.protocolVersion;
    if (this.role !== "responder" || this.state !== STATE.WAIT || !compatible) {
      this._send({ callId: message.callId, error: "hello rejected" });
      return;
    }
    this.state = STATE.READY;
    this._send({
      fn: "hello-ack",
      params: { protocolVersion: this.protocolVersion, capabilities: this.router.capabilities() },
      callId: message.callId,
    });
    this.onEvent({ event: "connection.state", data: { state: "ready" } });
  }

  _onHelloAck(message) {
    // Only an initiator in handshake expects an ack frame with fn=hello-ack.
    if (this.role !== "initiator" || this.state !== STATE.HANDSHAKE || !this.handshake) return;
    const params = message.params || {};
    if (params.protocolVersion !== this.protocolVersion) {
      this.handshake.reject(new Error("protocol version mismatch"));
      this.handshake = null;
      this._transition(STATE.CLOSED);
      return;
    }
    this.handshake.resolve({ capabilities: params.capabilities || [] });
    this.handshake = null;
    this.state = STATE.READY;
    this.onEvent({ event: "connection.state", data: { state: "ready" } });
  }

  _onHandshakeResult(message) {
    // Error response to hello (e.g. rejected by responder).
    if (!this.handshake) return;
    if (Object.prototype.hasOwnProperty.call(message, "error")) {
      this.handshake.reject(new Error(String(message.error)));
      this.handshake = null;
      this._transition(STATE.CLOSED);
      this.link.close();
    }
  }

  _onClose() {
    if (this.state === STATE.CLOSED) return;
    this._transition(STATE.CLOSED);
    if (this.handshake) {
      this.handshake.reject(new Error("link closed during handshake"));
      this.handshake = null;
    }
    for (const { reject } of this.pending.values()) reject(new Error("link closed"));
    this.pending.clear();
    this.onEvent({ event: "connection.state", data: { state: "closed", reason: "link closed" } });
  }

  _transition(next) {
    this.state = next;
  }
}

// In-memory bidirectional byte link for tests and local loopback. send() on
// either end delivers bytes to the peer's onData callback synchronously.
class MemoryLinkPair {
  constructor() {
    const aHandlers = { data: [], close: [] };
    const bHandlers = { data: [], close: [] };
    const make = (name, self, peer) => ({
      name,
      send: (buffer) => {
        if (self.close.fired) throw new Error(`link ${name} closed`);
        for (const cb of peer.data) cb(buffer);
      },
      onData: (cb) => self.data.push(cb),
      onClose: (cb) => self.close.push(cb),
      close: () => {
        if (self.close.fired) return;
        self.close.fired = true;
        for (const cb of self.close) cb();
      },
    });
    this.a = make("a", aHandlers, bHandlers);
    this.b = make("b", bHandlers, aHandlers);
  }
}

const __exports = { STATE, DeviceLinkSession, MemoryLinkPair };
export { STATE, DeviceLinkSession, MemoryLinkPair };
export default __exports;
