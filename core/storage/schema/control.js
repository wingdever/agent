// Control-plane audit events. Append-only: one row per management invocation,
// including denied/confirmation-required attempts. Parameters are redacted by
// core/control-plane before they reach this table.

export const CONTROL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS control_audit (
    id             integer  PRIMARY KEY,
    ts             TIMESTAMP NOT NULL DEFAULT now(),
    actor_kind     text NOT NULL,
    actor_id       text NOT NULL,
    session_id     text,
    profile_id     text,
    command        text NOT NULL,
    kind           text NOT NULL,
    risk           text NOT NULL,
    params_json    text NOT NULL,
    status         text NOT NULL,
    error          text,
    result_summary text,
    confirmation_id text
  )`,
  `CREATE INDEX IF NOT EXISTS idx_control_audit_ts ON control_audit (ts DESC)`,
];
