"use strict";

// Consumer-side wiring shared by the desktop launcher and the headless host.
//
// channel-service is a separate process: it owns platform connections,
// history and the HTTP/SSE surface. This wires the core side that discovers
// those instances, attaches message listeners, resolves sessions and reads
// history read-only. Both entrypoints use the same wiring so they cannot drift.

import path from "node:path";
import { createSessionBinder } from "../../lib/channel-consumer/sessions.js";
import { createConnectionManager } from "../../lib/channel-consumer/connections.js";
import { attachChannelListen } from "../loops/index.js";
import {
  discoverConsumerTargets, discoverHistoryTargets, serviceDataRoot,
} from "../../lib/channel-service/mode.js";
import { createChannelHistoryManager } from "../../lib/channel-history/manager.js";
import { PROJECT_ROOT } from "../../lib/paths/index.js";

export function createChannelConsumer({
  core,
  dataRoot = serviceDataRoot(),
  targets = null,
  historyTargets = null,
  attach = attachChannelListen,
  fetchImpl = globalThis.fetch,
  bindingsFile = undefined,
  log = () => {},
} = {}) {
  if (!core) throw new TypeError("channel consumer needs core");
  core.channelServices = new Map();

  const historyManager = createChannelHistoryManager({
    targets: historyTargets || discoverHistoryTargets({ dataRoot }),
    log,
  });
  core.channelHistoryManager = historyManager;

  const sessions = createSessionBinder({
    store: core.store,
    file: path.join(dataRoot, "channels", "sessions.json"),
    workspaceFolder: PROJECT_ROOT,
  });

  const connections = createConnectionManager({
    core,
    targets: targets || discoverConsumerTargets(),
    sessions,
    dataRoot,
    historyManager,
    attach,
    fetchImpl,
    bindingsFile,
    log,
  });
  core.channelConnections = connections;

  return {
    sessions,
    historyManager,
    connections,
    start: () => connections.start(),
    stop() {
      connections.stopAll();
      historyManager.closeAll();
    },
  };
}

export default { createChannelConsumer };
