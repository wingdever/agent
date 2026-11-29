// foundation schema statements. Append-only in parallel work; table semantic
// changes still belong to the storage owner.

export const FOUNDATION_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS workspaces (
    id            integer  PRIMARY KEY,
    folder_path   text NOT NULL UNIQUE,
    folder_name   text NOT NULL,
    created_at    TIMESTAMP NOT NULL DEFAULT now(),
    updated_at    TIMESTAMP NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_workspaces_updated ON workspaces (updated_at DESC)`,

  `CREATE TABLE IF NOT EXISTS tools (
    id    integer      PRIMARY KEY,
    name  text not null unique,
    description  text not null,
    schema_json  text not null,
    path  text,
    created_at TIMESTAMP NOT NULL DEFAULT now(),
    updated_at TIMESTAMP NOT NULL DEFAULT now()
  )`,

  `CREATE TABLE IF NOT EXISTS skills (
    id    integer      PRIMARY KEY,
    name  text,
    description  text,
    prompt TEXT,
    path  text,
    created_at TIMESTAMP NOT NULL DEFAULT now(),
    updated_at TIMESTAMP NOT NULL DEFAULT now()
  )`,

  `CREATE TABLE IF NOT EXISTS tool_skills (
    tool_id INTEGER NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
    skill_id INTEGER NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    PRIMARY KEY (tool_id, skill_id)
  )`,
];
