"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  encodeFrame, FrameDecoder, DEFAULT_MAX_FRAME, FrameError,
} from "../../../core/device-link/frame.js";

test("a frame round-trips through a decoder", () => {
  const msg = { fn: "device.info", callId: "1", params: { x: 1 } };
  const decoder = new FrameDecoder();
  const out = decoder.feed(encodeFrame(msg));
  assert.deepEqual(out, [msg]);
});

test("byte-by-byte chunks still reassemble one message", () => {
  const msg = { callId: "2", result: { ok: true } };
  const bytes = encodeFrame(msg);
  const decoder = new FrameDecoder();
  let got = [];
  for (const byte of bytes) got = got.concat(decoder.feed(Buffer.from([byte])));
  assert.deepEqual(got, [msg]);
});

test("a chunk holding several frames emits them in order", () => {
  const a = { callId: "1", result: 1 };
  const b = { callId: "2", result: 2 };
  const decoder = new FrameDecoder();
  const out = decoder.feed(Buffer.concat([encodeFrame(a), encodeFrame(b)]));
  assert.deepEqual(out, [a, b]);
});

test("a frame split at the header boundary is not emitted early", () => {
  const msg = { callId: "3", result: "hello" };
  const bytes = encodeFrame(msg);
  const decoder = new FrameDecoder();
  assert.deepEqual(decoder.feed(bytes.subarray(0, 2)), []);
  assert.deepEqual(decoder.feed(bytes.subarray(2, 6)), []);
  assert.deepEqual(decoder.feed(bytes.subarray(6)), [msg]);
});

test("oversized frames are rejected before the body is buffered", () => {
  assert.throws(() => encodeFrame({ data: "x".repeat(DEFAULT_MAX_FRAME) }), FrameError);
  const decoder = new FrameDecoder(16);
  const head = Buffer.allocUnsafe(4);
  head.writeUInt32BE(100, 0);
  assert.throws(() => decoder.feed(head), (err) => err.code === "FRAME_TOO_LARGE");
});
