// jobs schema statements. Append-only in parallel work; table semantic
// changes still belong to the storage owner.

export const JOBS_STATEMENTS = [
  // User jobs: tasks the model delegates to the human user via request_user_job.
  // The model-facing lifecycle mirrors DSH's job_* (create -> output/list/kill),
  // but there is no background process — the user completes the task in the real
  // world and reports back through an interactive card. status is one of
  // 'pending' | 'completed' | 'killed'.
  `CREATE TABLE IF NOT EXISTS user_jobs (
    id            integer  PRIMARY KEY,
    job_id        text     NOT NULL UNIQUE,
    session_id    integer  REFERENCES sessions (id) ON DELETE CASCADE,
    status        text     NOT NULL DEFAULT 'pending',
    description   text     NOT NULL,
    title         text,
    result        text,
    created_at    TIMESTAMP NOT NULL DEFAULT now(),
    updated_at    TIMESTAMP NOT NULL DEFAULT now()
  )`,

  // Background jobs owned by the agent runtime: a tool starts work, returns a
  // job id immediately, and the completion notice arrives in the session later.
  // Unlike user_jobs (tasks delegated to the human), these carry a real
  // in-process run. status is 'running' | 'completed' | 'failed' | 'killed';
  // output is the tail of the observation stream, persisted at settle time.
  `CREATE TABLE IF NOT EXISTS jobs (
    id          integer  PRIMARY KEY,
    job_id      text     NOT NULL UNIQUE,
    session_id  integer  REFERENCES sessions (id) ON DELETE CASCADE,
    kind        text     NOT NULL,
    label       text,
    status      text     NOT NULL DEFAULT 'running',
    detail      text,
    result      text,
    output      text,
    created_at  TIMESTAMP NOT NULL DEFAULT now(),
    started_at  TIMESTAMP NOT NULL DEFAULT now(),
    finished_at TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_jobs_session ON jobs (session_id, created_at DESC)`,
  // Which process owns a running job. Kept in a side table because pg-micro
  // rewrites a table's CREATE statement on ALTER TABLE and drops the dialect
  // marker, which makes the next open fail (`DEFAULT now()` is not portable).
  // Two processes (desktop + channel daemon) may share the same store file.
  `CREATE TABLE IF NOT EXISTS job_owners (
    id          integer  PRIMARY KEY,
    job_id      text     NOT NULL UNIQUE,
    pid         integer,
    boot        text,
    created_at  TIMESTAMP NOT NULL DEFAULT now()
  )`,

  // Agent Team task board. One board per subagent-tree root (`team_id` is the
  // root session id); members do not get a second membership table.
  // A row is a whole task snapshot; every mutation increments revision, and
  // store-level CAS rejects stale writes. Deleted rows stay as tombstones.
  `CREATE TABLE IF NOT EXISTS team_tasks (
    id           integer  PRIMARY KEY,
    team_id      integer  NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    seq          integer  NOT NULL,
    task_id      text     NOT NULL,
    revision     integer  NOT NULL DEFAULT 1,
    subject      text     NOT NULL,
    description  text     NOT NULL,
    status       text     NOT NULL DEFAULT 'pending',
    owner_id     integer,
    owner_name   text,
    blocked_by   text     NOT NULL DEFAULT '[]',
    write_scopes text     NOT NULL DEFAULT '[]',
    created_at   TIMESTAMP NOT NULL DEFAULT now(),
    updated_at   TIMESTAMP NOT NULL DEFAULT now()
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_team_tasks_id ON team_tasks (team_id, task_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_team_tasks_seq ON team_tasks (team_id, seq)`,
  `CREATE INDEX IF NOT EXISTS idx_team_tasks_status ON team_tasks (team_id, status)`,

  // ---- Host-level scheduled tasks ----
  // One row is one complete schedule snapshot. `timing` and `target` are JSON;
  // `next_at` is the committed next occurrence, not a projection of the rule.
  // `revision` is the CAS version used by schedule_edit and delivery commits.
  `CREATE TABLE IF NOT EXISTS schedules (
    id            integer  PRIMARY KEY,
    seq           integer  NOT NULL UNIQUE,
    schedule_id   text     NOT NULL UNIQUE,
    title         text     NOT NULL,
    prompt        text     NOT NULL,
    timing        text     NOT NULL,
    target        text     NOT NULL,
    status        text     NOT NULL DEFAULT 'active',
    next_at       TIMESTAMP NOT NULL,
    last_delivery text,
    revision      integer  NOT NULL DEFAULT 1,
    created_at    TIMESTAMP NOT NULL DEFAULT now(),
    updated_at    TIMESTAMP NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules (status, next_at)`,
  `CREATE INDEX IF NOT EXISTS idx_schedules_updated ON schedules (updated_at DESC)`,

  // Subagent delegation: parent/sub session link; agent_name is the model-side
  // name, unique among siblings; discarded_at marks an undeliverable settlement
  // (see docs/subagent/subagent.md §6.4).
  // delivery is the result policy fixed at creation: 'parent' posts a settlement
  // notice to the parent conversation, 'caller' leaves the result to whoever
  // started the child. It is persisted so a released-then-woken child keeps the
  // same policy, independent of whether its instance is resident.
  `CREATE TABLE IF NOT EXISTS subagents (
    sub_sess_id  integer NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
    par_sess_id  integer NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    agent_name   text    NOT NULL,
    delivery     text    NOT NULL DEFAULT 'parent',
    discarded_at TIMESTAMP
  )`,
  `CREATE INDEX IF NOT EXISTS idx_subagents_name ON subagents (par_sess_id, agent_name)`,

  // Delegation tool_call <-> first user message in the child session.
  `CREATE TABLE IF NOT EXISTS subagent_prompts (
    call_id   integer REFERENCES calls(id),
    prompt_id integer REFERENCES messages(id)
  )`,

  // Child's final output message <-> settlement user message in the parent session.
  `CREATE TABLE IF NOT EXISTS subagent_settles (
    output_id integer REFERENCES messages(id),
    settle_id integer REFERENCES messages(id)
  )`,
];
