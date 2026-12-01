// Schema statement groups. The order here is the execution order; keep it
// stable and append new domain groups at the end. Each group owns its own
// file so a feature branch normally edits one statement list, not this array.

import { FOUNDATION_STATEMENTS } from "./foundation.js";
import { CONVERSATION_STATEMENTS } from "./conversation.js";
import { JOBS_STATEMENTS } from "./jobs.js";
import { FLOWS_STATEMENTS } from "./flows.js";
import { A2A_STATEMENTS } from "./a2a.js";
import { ROUTER_STATEMENTS } from "./router.js";
import { CONTROL_STATEMENTS } from "./control.js";

export const SCHEMA_STATEMENTS = [
  ...FOUNDATION_STATEMENTS,
  ...CONVERSATION_STATEMENTS,
  ...JOBS_STATEMENTS,
  ...FLOWS_STATEMENTS,
  ...A2A_STATEMENTS,
  ...ROUTER_STATEMENTS,
  ...CONTROL_STATEMENTS,
];
