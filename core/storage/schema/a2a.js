// a2a schema statements. Append-only in parallel work; table semantic
// changes still belong to the storage owner.

export const A2A_STATEMENTS = [
  // ---- A2A protocol domain ----
  // The A2A Task/Context is a protocol-level contract, not an alias for
  // sessions/turns. A context binds one external contextId to one durable
  // session; a task can span several internal turns.
  `CREATE TABLE IF NOT EXISTS a2a_instances (
    id           integer  PRIMARY KEY,
    instance_id  text     NOT NULL UNIQUE,
    name         text     NOT NULL,
    description  text,
    version      text     NOT NULL DEFAULT '0.1.0',
    workspace_id integer  NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    skills         text     NOT NULL DEFAULT '[]',
    token_env      text,
    approval_policy text    NOT NULL DEFAULT 'deny',
    enabled      integer  NOT NULL DEFAULT 1,
    created_at   TIMESTAMP NOT NULL DEFAULT now(),
    updated_at   TIMESTAMP NOT NULL DEFAULT now()
  )`,

  `CREATE TABLE IF NOT EXISTS a2a_contexts (
    id          integer  PRIMARY KEY,
    context_id  text     NOT NULL UNIQUE,
    instance_id text     NOT NULL,
    session_id  integer  NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    created_at  TIMESTAMP NOT NULL DEFAULT now(),
    updated_at  TIMESTAMP NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_a2a_contexts_session ON a2a_contexts (session_id)`,

  `CREATE TABLE IF NOT EXISTS a2a_tasks (
    id             integer  PRIMARY KEY,
    task_id        text     NOT NULL UNIQUE,
    context_id     text     NOT NULL,
    session_id     integer  NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    instance_id    text     NOT NULL,
    skill          text     NOT NULL DEFAULT 'chat',
    state          text     NOT NULL DEFAULT 'TASK_STATE_SUBMITTED',
    status_message text,
    last_message_id text,
    input          text,
    artifacts      text     NOT NULL DEFAULT '[]',
    error          text,
    revision       integer  NOT NULL DEFAULT 1,
    created_at     TIMESTAMP NOT NULL DEFAULT now(),
    updated_at     TIMESTAMP NOT NULL DEFAULT now(),
    finished_at    TIMESTAMP
  )`,
  `CREATE INDEX IF NOT EXISTS idx_a2a_tasks_context ON a2a_tasks (context_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_a2a_tasks_state ON a2a_tasks (state)`,

  `CREATE TABLE IF NOT EXISTS a2a_messages (
    id          integer  PRIMARY KEY,
    message_id  text     NOT NULL UNIQUE,
    task_id     text     NOT NULL,
    role        text     NOT NULL,
    parts       text     NOT NULL DEFAULT '[]',
    created_at  TIMESTAMP NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_a2a_messages_task ON a2a_messages (task_id)`,
];
