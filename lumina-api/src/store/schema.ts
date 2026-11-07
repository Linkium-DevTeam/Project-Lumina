/**
 * 建表语句与轻量迁移。
 *
 * 同一份 DDL 要在两种引擎上跑通：
 * - node:sqlite（本地 / Docker / Cloudflare Containers）
 * - D1（Cloudflare Workers，底层同为 SQLite）
 * 所以只用两边都支持的语法：`CREATE TABLE IF NOT EXISTS`、`strftime`、`CHECK`。
 * 不写 WAL / 触发器 / 自定义函数——D1 不支持，node:sqlite 侧单独设置。
 */

export const SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id     TEXT NOT NULL UNIQUE,
    nickname      TEXT NOT NULL,
    aid_mode      INTEGER NOT NULL DEFAULT 0,
    embed_preset_id TEXT,
    device_secret TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`,
  `CREATE TABLE IF NOT EXISTS api_keys (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider    TEXT NOT NULL,
    model       TEXT NOT NULL,
    base_url    TEXT,
    format      TEXT NOT NULL DEFAULT 'openai',
    label       TEXT NOT NULL DEFAULT '',
    ciphertext  TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'private' CHECK (status IN ('private','pool')),
    fail_count  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    donated_at  TEXT,
    last_used_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_keys_owner  ON api_keys(owner_id)`,
  `CREATE INDEX IF NOT EXISTS idx_keys_status ON api_keys(status)`,
  `CREATE TABLE IF NOT EXISTS pool_usage (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day        TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('pool','watchman')),
    requests   INTEGER NOT NULL DEFAULT 0,
    UNIQUE (user_id, day, kind)
  )`,
  `CREATE TABLE IF NOT EXISTS chat_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('user','assistant')),
    content     TEXT NOT NULL,
    provider    TEXT,
    source      TEXT,
    emotion     TEXT,
    intensity   REAL,
    care        TEXT,
    prompt_tokens     INTEGER,
    completion_tokens INTEGER,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`,
  `CREATE TABLE IF NOT EXISTS embeds (
    id          TEXT PRIMARY KEY,
    label       TEXT NOT NULL DEFAULT '',
    provider    TEXT NOT NULL,
    model       TEXT NOT NULL,
    base_url    TEXT,
    format      TEXT NOT NULL DEFAULT 'openai',
    ciphertext  TEXT NOT NULL,
    greeting    TEXT NOT NULL DEFAULT '',
    manage_hash TEXT,
    expires_at  TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_logs_user ON chat_logs(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_keys_pool ON api_keys(status, provider, last_used_at)`,
  `CREATE INDEX IF NOT EXISTS idx_embeds_manage ON embeds(manage_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_logs_user_role ON chat_logs(user_id, role, id)`,
];

/**
 * 旧库补列（node:sqlite 没有 ADD COLUMN IF NOT EXISTS）。
 * 只对 Node 侧执行——D1 是新建库，`SCHEMA` 里已含全部列。
 */
export interface ColumnPatch {
  table: string;
  column: string;
  /** 追加列时使用的完整 DDL 片段 */
  ddl: string;
}

export const LEGACY_COLUMN_PATCHES: readonly ColumnPatch[] = [
  { table: "api_keys", column: "format", ddl: "ALTER TABLE api_keys ADD COLUMN format TEXT NOT NULL DEFAULT 'openai'" },
  { table: "chat_logs", column: "care", ddl: "ALTER TABLE chat_logs ADD COLUMN care TEXT" },
  { table: "chat_logs", column: "prompt_tokens", ddl: "ALTER TABLE chat_logs ADD COLUMN prompt_tokens INTEGER" },
  { table: "chat_logs", column: "completion_tokens", ddl: "ALTER TABLE chat_logs ADD COLUMN completion_tokens INTEGER" },
  { table: "users", column: "embed_preset_id", ddl: "ALTER TABLE users ADD COLUMN embed_preset_id TEXT" },
  { table: "users", column: "device_secret", ddl: "ALTER TABLE users ADD COLUMN device_secret TEXT" },
  { table: "embeds", column: "manage_hash", ddl: "ALTER TABLE embeds ADD COLUMN manage_hash TEXT" },
  { table: "embeds", column: "expires_at", ddl: "ALTER TABLE embeds ADD COLUMN expires_at TEXT" },
];

/** 互助配额按 UTC 日清零：简单、跨时区一致，也不依赖数据库时区设置。 */
export function today(): string {
  return new Date().toISOString().slice(0, 10);
}
