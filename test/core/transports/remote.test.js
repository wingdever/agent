"use strict";

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RemoteAccess } from "../../../core/remote/index.js";
import { createRemoteTransport } from "../../../core/transports/remote.js";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agent-remote-test-"));
}

test("remote listener uses the configured public URL for pairing payloads", async () => {
  const dir = tempDir();
  const remote = new RemoteAccess({ dir });
  const transport = createRemoteTransport({ port: 0, host: "127.0.0.1", publicUrl: "https://agent.example.test:18766" });
  remote.setListener(() => transport.start({ remote }));
  try {
    await remote.startListener();
    assert.equal(remote.url, "https://agent.example.test:18766");
    const payload = remote.startPairing();
    assert.equal(payload.url, "https://agent.example.test:18766");
  } finally {
    await remote.stopListener();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("remote listener advertises the bound port when no public URL is set", async () => {
  const dir = tempDir();
  const remote = new RemoteAccess({ dir });
  const transport = createRemoteTransport({ port: 0, host: "127.0.0.1" });
  remote.setListener(() => transport.start({ remote }));
  try {
    await remote.startListener();
    assert.match(remote.url, /^https:\/\/127\.0\.0\.1:\d+$/);
  } finally {
    await remote.stopListener();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
