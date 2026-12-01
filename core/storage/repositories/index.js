"use strict";

// Domain repositories over one Store. Each repository owns the table shape and
// row mapping for its domain; Store.run keeps the legacy op names as a
// compatibility facade. New storage work belongs here, not in store.js.

import { ConversationRepository } from "./conversation.js";
import { WorkspaceRepository } from "./workspace.js";
import { CompactionRepository } from "./compaction.js";
import { ContextRepository } from "./context.js";
import { SubagentRepository } from "./subagent.js";
import { RegistryRepository } from "./registry.js";
import { JobsRepository } from "./jobs.js";
import { TeamRepository } from "./team.js";
import { ScheduleRepository } from "./schedule.js";
import { A2ARepository } from "./a2a.js";
import { FlowRepository } from "./flow.js";
import { RouterRepository } from "./router.js";
import { ControlRepository } from "./control.js";

export function createRepositories(store) {
  return {
    workspace: new WorkspaceRepository(store),
    conversation: new ConversationRepository(store),
    compaction: new CompactionRepository(store),
    context: new ContextRepository(store),
    subagent: new SubagentRepository(store),
    registry: new RegistryRepository(store),
    jobs: new JobsRepository(store),
    team: new TeamRepository(store),
    schedule: new ScheduleRepository(store),
    a2a: new A2ARepository(store),
    flow: new FlowRepository(store),
    router: new RouterRepository(store),
    control: new ControlRepository(store),
  };
}

const __exports = { createRepositories };
export default __exports;
