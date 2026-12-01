"use strict";

// RPC domains are discovered by directory. Adding a command domain must not
// require editing core/rpc/index.js; this test proves the loader contract and
// checks the real handlers tree.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRpc } from "../../../core/rpc/index.js";

test("createRpc discovers a new handler file without a central registration", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rpc-domain-"));
  fs.writeFileSync(path.join(dir, "example.js"), `
    export default function defineExampleCommands(rpc) {
      rpc.define({
        name: "test.ping",
        params: { type: "object", properties: {}, additionalProperties: false },
        streaming: false,
        handler: () => "pong",
      });
    }
  `);
  const rpc = await createRpc({}, { handlersDir: dir, strict: false });
  assert.equal(rpc.domainCount, 1);
  assert.equal(rpc.list().length, 1);
  assert.equal(await rpc.handle("test.ping", {}), "pong");
});

test("the real handlers directory loads every registered command", async () => {
  const rpc = await createRpc({});
  const commands = rpc.list().map((command) => command.name);
  assert.ok(rpc.domainCount >= 10);
  assert.ok(commands.includes("chat.send"));
  assert.ok(commands.includes("loops.upsert"));
  assert.equal(new Set(commands).size, commands.length);
});
