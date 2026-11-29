// conversation schema statements. Append-only in parallel work; table semantic
// changes still belong to the storage owner.

export const CONVERSATION_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS sessions (
    id    integer      PRIMARY KEY,
    workspace_id  INTEGER     NOT NULL REFERENCES workspaces (id) ON DELETE CASCADE,
    kind  text    NOT NULL DEFAULT 'normal',  -- normal | subagent
    name  text    NOT NULL,
    description  text,
    activity  text  NOT NULL DEFAULT 'research',
    profile_id  text,
    profile_source text,
    profile_snapshot text,
    profile_hash text,
    deleted_at   TIMESTAMP,
    created_at    TIMESTAMP NOT NULL DEFAULT now(),
    updated_at    TIMESTAMP NOT NULL DEFAULT now()
  )`,

  // per-session 序号分配器的缓存。next_seq 只增不减，保证序号不复用；
  // messages.surface_seq 与 compactions.seq 共用这个序号空间。
  `CREATE TABLE IF NOT EXISTS session_seq_counters (
    session_id  integer  PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
    next_seq    integer  NOT NULL DEFAULT 0
  )`,

  // fork 继承：子会话不复制父历史，只记录继承到父的哪条消息为止。
  // 回放时按父会话的 compactions 与 parent_boundary_seq 拼接继承段。
  `CREATE TABLE IF NOT EXISTS session_forks (
    child_session_id     integer  PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
    parent_session_id    integer  NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    parent_boundary_seq  integer  NOT NULL,   -- 父会话最后一条已完成消息的 surface_seq
    created_at           TIMESTAMP NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_session_forks_parent ON session_forks (parent_session_id)`,

  `CREATE TABLE IF NOT EXISTS turns (
    id          integer PRIMARY KEY,
    session_id  INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    seq  integer not null,
    status text not null default 'pending',
    created_at  TIMESTAMP NOT NULL DEFAULT now(),
    updated_at  TIMESTAMP NOT NULL DEFAULT now(),
    unique (session_id, seq)
  )`,

  `CREATE TABLE IF NOT EXISTS steps (
    id integer PRIMARY KEY,
    turn_id INTEGER NOT NULL REFERENCES turns (id) ON DELETE CASCADE,
    seq  integer not null,
    status text not null default 'pending',
    created_at  TIMESTAMP NOT NULL DEFAULT now(),
    updated_at  TIMESTAMP NOT NULL DEFAULT now(),
    unique (turn_id, seq)
  )`,

  `CREATE TABLE IF NOT EXISTS contents (
    id          integer PRIMARY KEY,
    content     text  NOT NULL,
    created_at  TIMESTAMP NOT NULL DEFAULT now()
  )`,

  `CREATE TABLE IF NOT EXISTS messages (
    id          integer PRIMARY KEY,
    step_id     INTEGER NOT NULL REFERENCES steps (id) ON DELETE CASCADE,
    seq         integer not null,
    surface_seq integer not null default 0,  -- per-session 序号，与 compactions.seq 共用
    role        text  NOT NULL,
    source      text,                          -- 消息产生机制: user_input | subagent-prompt | subagent-settle | agent-message
    content_id  integer references contents (id) on delete cascade,
    thought_id  integer references contents (id) on delete cascade,
    created_at  TIMESTAMP NOT NULL DEFAULT now(),
    updated_at  TIMESTAMP NOT NULL DEFAULT now(),
    unique(step_id, seq)
  )`,

  `CREATE TABLE IF NOT EXISTS calls (
    id          integer PRIMARY KEY,
    reply_id    INTEGER NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
    seq         integer not null,
    call_id     text,
    name        text  NOT NULL,
    "arguments"   text,
    description text,
    status      text not null default 'pending',
    result_id   integer REFERENCES contents (id),
    error       text,
    category    text not null,
    created_at  TIMESTAMP NOT NULL DEFAULT now(),
    updated_at  TIMESTAMP NOT NULL DEFAULT now(),
    unique (reply_id, seq)
  )`,

  // 压缩记录：一次压缩一行。seq 与 messages.surface_seq 共用同一个 per-session
  // 序列，同时作为摘要节点（checkpoint）在 surface 里的序号。锁 = 同一 boot 内
  // status='running' 的行；进程重启后旧 boot 的 running 自动失效。
  // 摘要正文存于 contents（summary_content_id），surface 回放时现拼 framed checkpoint。
  `CREATE TABLE IF NOT EXISTS compactions (
    id                  integer  PRIMARY KEY,
    session_id          integer  NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    seq                 integer  NOT NULL,
    start_seq           integer  NOT NULL,   -- 被压缩的第一条 surface 节点 seq
    end_seq             integer  NOT NULL,   -- 被压缩的最后一条 surface 节点 seq
    summary_content_id  integer  REFERENCES contents (id),
    trigger             text,                -- manual | pressure | context-overflow
    provider            text,
    model               text,
    status              text     NOT NULL,   -- running | succeeded | failed
    error               text,
    boot                text,
    created_at          TIMESTAMP NOT NULL DEFAULT now(),
    finished_at         TIMESTAMP,
    unique (session_id, seq)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_compactions_session ON compactions (session_id, seq)`,

  // Token-meter usage anchor (DSH tokenMeter anchor): the latest successful
  // request's canonical header, the surface price at that request, and the
  // provider-reported usage. Measure() reuses usage while the header matches
  // and applies the signed surface delta on top.
  `CREATE TABLE IF NOT EXISTS token_anchors (
    session_id        integer  PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
    header_key        text     NOT NULL,
    header_tokens     integer  NOT NULL,
    input_tokens      integer  NOT NULL,
    assistant_tokens  integer  NOT NULL,
    usage_total       integer  NOT NULL,
    created_at        TIMESTAMP NOT NULL DEFAULT now(),
    updated_at        TIMESTAMP NOT NULL DEFAULT now()
  )`,

  // Deterministic tool-result pruning: the original message row stays intact,
  // and history assembly substitutes the pruned text. Mirrors DSH's
  // compaction-tool-result-pruner defaults (8192 / 4096 / 1024 code points).
  `CREATE TABLE IF NOT EXISTS tool_result_prunes (
    message_id   integer  PRIMARY KEY REFERENCES messages (id) ON DELETE CASCADE,
    content      text     NOT NULL,
    chars_before integer  NOT NULL,
    chars_after  integer  NOT NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT now()
  )`,
];
