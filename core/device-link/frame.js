"use strict";

// Length-prefixed framing on top of a reliable byte stream.
// Frame = 4-byte big-endian length + UTF-8 JSON; length counts JSON bytes only.
// Large messages are split into frames by the sender and reassembled here by
// the receiver, which only emits a message once a whole frame has arrived.

const HEADER_BYTES = 4;
const DEFAULT_MAX_FRAME = 64 * 1024;

class FrameError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "FrameError";
    this.code = code;
  }
}

function encodeFrame(message, maxFrame = DEFAULT_MAX_FRAME) {
  const json = Buffer.from(JSON.stringify(message), "utf8");
  if (json.length > maxFrame) {
    throw new FrameError(`frame too large: ${json.length} > ${maxFrame}`, "FRAME_TOO_LARGE");
  }
  const header = Buffer.allocUnsafe(HEADER_BYTES);
  header.writeUInt32BE(json.length, 0);
  return Buffer.concat([header, json]);
}

// Streaming decoder: feed() accepts any chunk boundary, including a single
// byte at a time or several frames in one chunk. Emitted values are the parsed
// JSON messages. A frame whose declared length exceeds maxFrame is rejected
// before its body is buffered.
class FrameDecoder {
  constructor(maxFrame = DEFAULT_MAX_FRAME) {
    this.maxFrame = maxFrame;
    this.chunks = [];
    this.buffered = 0;
    // Length state is read from the leading 4 bytes of the accumulated stream.
    this.expected = null;
  }

  feed(chunk) {
    if (!Buffer.isBuffer(chunk)) chunk = Buffer.from(chunk);
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    const messages = [];
    for (;;) {
      if (this.buffered < HEADER_BYTES) break;
      if (this.expected === null) {
        const head = this._peek(HEADER_BYTES);
        this.expected = head.readUInt32BE(0);
        if (this.expected > this.maxFrame) {
          throw new FrameError(`frame too large: ${this.expected} > ${this.maxFrame}`, "FRAME_TOO_LARGE");
        }
      }
      const total = HEADER_BYTES + this.expected;
      if (this.buffered < total) break;
      const frame = this._take(total);
      messages.push(JSON.parse(frame.subarray(HEADER_BYTES).toString("utf8")));
      this.expected = null;
    }
    return messages;
  }

  _peek(n) {
    // Assemble the first n bytes without consuming them.
    let out = Buffer.allocUnsafe(n);
    let filled = 0;
    for (const chunk of this.chunks) {
      if (filled >= n) break;
      const take = Math.min(chunk.length, n - filled);
      chunk.copy(out, filled, 0, take);
      filled += take;
    }
    return out.subarray(0, filled);
  }

  _take(n) {
    const out = Buffer.allocUnsafe(n);
    let filled = 0;
    while (filled < n) {
      const chunk = this.chunks[0];
      const take = Math.min(chunk.length, n - filled);
      chunk.copy(out, filled, 0, take);
      filled += take;
      if (take === chunk.length) this.chunks.shift();
      else this.chunks[0] = chunk.subarray(take);
    }
    this.buffered -= n;
    return out;
  }
}

const __exports = { HEADER_BYTES, DEFAULT_MAX_FRAME, FrameError, encodeFrame, FrameDecoder };
export { HEADER_BYTES, DEFAULT_MAX_FRAME, FrameError, encodeFrame, FrameDecoder };
export default __exports;
