// Router domain schema. There is one interaction area, so no entity row
// represents it: the router holder and its governance session binding live in
// user/router.json. A Task records authorized work, an Assignment binds it to
// one external worker, and a Report is the worker's structured result.

export const ROUTER_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS router_tasks (
    id           integer  PRIMARY KEY,
    title        text     NOT NULL,
    prompt       text     NOT NULL,
    cwd_path     text,
    cwd_machine  text     CHECK (cwd_machine IN ('host', 'remote')),
    status       text     NOT NULL DEFAULT 'open',
    created_at   TIMESTAMP NOT NULL DEFAULT now(),
    updated_at   TIMESTAMP NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_router_tasks_status ON router_tasks (status)`,

  `CREATE TABLE IF NOT EXISTS router_assignments (
    id             integer  PRIMARY KEY,
    task_id        integer  NOT NULL REFERENCES router_tasks(id) ON DELETE CASCADE,
    status         text     NOT NULL DEFAULT 'pending',
    worker_id      text     NOT NULL,
    acp_session_id text,
    stop_reason    text,
    created_at     TIMESTAMP NOT NULL DEFAULT now(),
    ended_at       TIMESTAMP
  )`,
  `CREATE INDEX IF NOT EXISTS idx_router_assignments_task ON router_assignments (task_id, status)`,

  `CREATE TABLE IF NOT EXISTS router_reports (
    id            integer  PRIMARY KEY,
    assignment_id integer  NOT NULL REFERENCES router_assignments(id) ON DELETE CASCADE,
    status        text     NOT NULL,
    summary       text     NOT NULL,
    reviewed_at   TIMESTAMP,
    reviewed_by   text,
    created_at    TIMESTAMP NOT NULL DEFAULT now()
  )`,
  // One Report per Assignment: the repository also checks before insert, this
  // index makes the invariant hold under a crash/retry race.
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_router_reports_assignment ON router_reports (assignment_id)`,
];
