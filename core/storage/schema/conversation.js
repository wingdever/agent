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
    tail_message_id integer,
    discarded_at TIMESTAMP,
    deleted_at   TIMESTAMP,
    created_at    TIMESTAMP NOT NULL DEFAULT now(),
    updated_at    TIMESTAMP NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_tail ON sessions (tail_message_id)`,

  // 消息链：prev_message_id 串起跨轮次的历史，多个消息可指向同一前驱形成分叉。
  // turn_id / step_id 是分组标记；turn_seq / step_seq 用于投影轮次与步骤号。
  `CREATE TABLE IF NOT EXISTS messages (
    id          integer PRIMARY KEY,
    prev_message_id integer REFERENCES messages (id),
    role        text  NOT NULL,
    content     text,
    thought     text,
    source      text,                          -- 消息产生机制: user_input | subagent-prompt | subagent-settle | agent-message
    tool_call_id text,
    turn_id     integer,
    step_id     integer,
    turn_seq    integer,
    step_seq    integer,
    created_at  TIMESTAMP NOT NULL DEFAULT now(),
    updated_at  TIMESTAMP NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_prev ON messages (prev_message_id)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_step ON messages (step_id)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_turn ON messages (turn_id)`,

  // calls 保存助手消息的工具调用请求：reply_id 指向 messages.id；
  // 工具执行结果以 role='tool'、tool_call_id 的独立消息结点挂在链上。
  `CREATE TABLE IF NOT EXISTS calls (
    id          integer PRIMARY KEY,
    reply_id    INTEGER NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
    seq         integer not null,
    call_id     text,
    name        text  NOT NULL,
    "arguments"   text,
    description text,
    status      text not null default 'pending',
    result      text,
    error       text,
    category    text not null,
    created_at  TIMESTAMP NOT NULL DEFAULT now(),
    updated_at  TIMESTAMP NOT NULL DEFAULT now(),
    unique (reply_id, seq)
  )`,

  // 压缩锚点：摘要不混入消息链，covers_until_message_id 指向摘要替代的最后一条消息。
  // 归属由覆盖消息在链上的可达性决定，共享前缀内的锚点被子分支继承。
  `CREATE TABLE IF NOT EXISTS compaction_anchors (
    id          integer PRIMARY KEY,
    covers_until_message_id integer NOT NULL REFERENCES messages (id),
    summary     text NOT NULL,
    trigger     text,
    created_at  TIMESTAMP NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_compaction_anchors_covers ON compaction_anchors (covers_until_message_id)`,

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
