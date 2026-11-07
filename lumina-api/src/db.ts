import { DatabaseSync } from "node:sqlite";
import { resolve, isAbsolute } from "node:path";
import { config, ensureDataDir } from "./config.js";
/**
 * 校验并解析数据库文件路径。
 * 路径来自运维者的环境变量而非终端用户，但仍做白名单校验作为纵深防御：
 * 只允许常见路径字符，拒绝控制字符与 shell 元字符。
 */
export function resolveDbPath(raw: string): string {
  if (!raw || raw.length > 1024) throw new Error("LUMINA_DB_PATH 配置非法");
  if (/[\0\r\n;&|`$<>]/.test(raw)) throw new Error("LUMINA_DB_PATH 含有非法字符");
  const p = isAbsolute(raw) ? raw : resolve(process.cwd(), raw);
  if (!/\.(db|sqlite|sqlite3)$/i.test(p)) {
    throw new Error("LUMINA_DB_PATH 必须以 .db / .sqlite / .sqlite3 结尾");
  }
  return p;
}

export const db = (() => {
  ensureDataDir();
  return new DatabaseSync(resolveDbPath(config.dbPath));
})();

/** node:sqlite 的语句执行入口（执行 SQL，不涉及任何进程/命令）。 */
function run(sql: string): void {
  db.prepare(sql).run();
}

// busy_timeout 必须最先设置：切 WAL 需要短暂独占锁，
// 多个测试/进程同时打开同一文件时，否则会立刻抛 "database is locked"。
run("PRAGMA busy_timeout = 5000;");
run("PRAGMA journal_mode = WAL;");
run("PRAGMA foreign_keys = ON;");

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id     TEXT NOT NULL UNIQUE,
    nickname      TEXT NOT NULL,
    aid_mode      INTEGER NOT NULL DEFAULT 0,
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
    prompt_tokens     INTEGER,
    completion_tokens INTEGER,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`,  `CREATE TABLE IF NOT EXISTS embeds (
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

for (const stmt of SCHEMA) run(stmt);

// 轻量迁移：旧库补列（node:sqlite 无 ADD COLUMN IF NOT EXISTS）
const keyCols = db.prepare("PRAGMA table_info(api_keys)").all() as Array<{ name: string }>;
if (!keyCols.some((c) => c.name === "format")) {
  run("ALTER TABLE api_keys ADD COLUMN format TEXT NOT NULL DEFAULT 'openai'");
}
const logCols = db.prepare("PRAGMA table_info(chat_logs)").all() as Array<{ name: string }>;
if (!logCols.some((c) => c.name === "care")) {
  run("ALTER TABLE chat_logs ADD COLUMN care TEXT");
}
// 上游回传的用量：只做统计展示，缺失（很多兼容实现不报）就留 NULL
if (!logCols.some((c) => c.name === "prompt_tokens")) {
  run("ALTER TABLE chat_logs ADD COLUMN prompt_tokens INTEGER");
}
if (!logCols.some((c) => c.name === "completion_tokens")) {
  run("ALTER TABLE chat_logs ADD COLUMN completion_tokens INTEGER");
}
const userCols = db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
if (!userCols.some((c) => c.name === "embed_preset_id")) {
  run("ALTER TABLE users ADD COLUMN embed_preset_id TEXT");
}
if (!userCols.some((c) => c.name === "device_secret")) {
  run("ALTER TABLE users ADD COLUMN device_secret TEXT");
}
const embedCols = db.prepare("PRAGMA table_info(embeds)").all() as Array<{ name: string }>;
if (embedCols.length > 0 && !embedCols.some((c) => c.name === "manage_hash")) {
  run("ALTER TABLE embeds ADD COLUMN manage_hash TEXT");
}
if (embedCols.length > 0 && !embedCols.some((c) => c.name === "expires_at")) {
  run("ALTER TABLE embeds ADD COLUMN expires_at TEXT");
}

/** 今日日期（UTC，yyyy-mm-dd）。互助配额按 UTC 日清零，简单且一致。 */
export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface UserRow {
  id: number;
  device_id: string;
  nickname: string;
  aid_mode: number;
  embed_preset_id: string | null;
  /** 设备密钥的 SHA-256 hex；旧库/旧用户可能为 null */
  device_secret: string | null;
  created_at: string;
}

export interface EmbedRow {
  id: string;
  label: string;
  provider: string;
  model: string;
  base_url: string | null;
  format: string;
  ciphertext: string;
  greeting: string;
  manage_hash: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface KeyRow {
  id: number;
  owner_id: number;
  provider: string;
  model: string;
  base_url: string | null;
  format: string;
  label: string;
  ciphertext: string;
  status: "private" | "pool";
  fail_count: number;
  created_at: string;
  donated_at: string | null;
  last_used_at: string | null;
}

export interface ChatLogRow {
  id: number;
  user_id: number;
  role: "user" | "assistant";
  content: string;
  provider: string | null;
  source: string | null;
  emotion: string | null;
  intensity: number | null;
  care: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  created_at: string;
}

export function getUser(id: number): UserRow | undefined {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
}

export function getUserByDevice(deviceId: string): UserRow | undefined {
  return db.prepare("SELECT * FROM users WHERE device_id = ?").get(deviceId) as UserRow | undefined;
}

export function createUser(
  deviceId: string,
  nickname: string,
  embedPresetId: string | null = null,
  deviceSecretHash: string | null = null,
): UserRow {
  db.prepare(
    "INSERT INTO users (device_id, nickname, embed_preset_id, device_secret) VALUES (?, ?, ?, ?)",
  ).run(deviceId, nickname, embedPresetId, deviceSecretHash);
  return getUserByDevice(deviceId)!;
}

/** 绑定/轮换设备密钥（只存哈希）。 */
export function setUserDeviceSecret(userId: number, deviceSecretHash: string): void {
  db.prepare("UPDATE users SET device_secret = ? WHERE id = ?").run(deviceSecretHash, userId);
}

export function setUserEmbedPreset(userId: number, presetId: string | null): void {
  db.prepare("UPDATE users SET embed_preset_id = ? WHERE id = ?").run(presetId, userId);
}

// ── 嵌入预设 ──

export function createEmbed(e: Omit<EmbedRow, "created_at">): EmbedRow {
  db.prepare(
    "INSERT INTO embeds (id, label, provider, model, base_url, format, ciphertext, greeting, manage_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    e.id,
    e.label,
    e.provider,
    e.model,
    e.base_url,
    e.format,
    e.ciphertext,
    e.greeting,
    e.manage_hash,
    e.expires_at,
  );
  return getEmbed(e.id)!;
}

export function getEmbed(id: string): EmbedRow | undefined {
  return db.prepare("SELECT * FROM embeds WHERE id = ?").get(id) as EmbedRow | undefined;
}

/** 过期的临时预设视为不存在（惰性淘汰）。 */
export function getEmbedLive(id: string): EmbedRow | undefined {
  const e = getEmbed(id);
  if (!e) return undefined;
  if (e.expires_at && new Date(e.expires_at).getTime() <= Date.now()) return undefined;
  return e;
}

export function listEmbeds(): EmbedRow[] {
  return db.prepare("SELECT * FROM embeds ORDER BY created_at DESC").all() as unknown as EmbedRow[];
}

export function countLiveEmbeds(): number {
  // 只统计匿名临时预设（admin 创建的永久预设不受临时上限约束）
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM embeds WHERE expires_at IS NOT NULL AND expires_at > ?")
    .get(new Date().toISOString()) as { n: number };
  return row.n;
}

/** 物理删除已过期的临时预设（定期调用）。 */
export function purgeExpiredEmbeds(): number {
  const r = db
    .prepare("DELETE FROM embeds WHERE expires_at IS NOT NULL AND expires_at <= ?")
    .run(new Date().toISOString());
  return Number(r.changes);
}

export function findEmbedIdByManageHash(hash: string): string | null {
  const row = db
    .prepare("SELECT id FROM embeds WHERE manage_hash = ?")
    .get(hash) as { id: string } | undefined;
  return row?.id ?? null;
}

export function deleteEmbed(id: string): void {
  db.prepare("DELETE FROM embeds WHERE id = ?").run(id);
}

export function setAidMode(userId: number, enabled: boolean): void {
  db.prepare("UPDATE users SET aid_mode = ? WHERE id = ?").run(enabled ? 1 : 0, userId);
}

export function listKeys(ownerId: number): KeyRow[] {
  return db
    .prepare("SELECT * FROM api_keys WHERE owner_id = ? ORDER BY id")
    .all(ownerId) as unknown as KeyRow[];
}

export function getKey(id: number): KeyRow | undefined {
  return db.prepare("SELECT * FROM api_keys WHERE id = ?").get(id) as KeyRow | undefined;
}

/** 池候选一次最多取 8 把（按 last_used_at 轮转），避免一次请求遍历整池。 */
const POOL_CANDIDATE_LIMIT = 8;

export function listPoolKeys(provider?: string): KeyRow[] {
  if (provider) {
    return db
      .prepare(
        "SELECT * FROM api_keys WHERE status = 'pool' AND provider = ? " +
          "ORDER BY last_used_at IS NOT NULL, last_used_at, id LIMIT ?",
      )
      .all(provider, POOL_CANDIDATE_LIMIT) as unknown as KeyRow[];
  }
  return db
    .prepare(
      "SELECT * FROM api_keys WHERE status = 'pool' " +
        "ORDER BY last_used_at IS NOT NULL, last_used_at, id LIMIT ?",
    )
    .all(POOL_CANDIDATE_LIMIT) as unknown as KeyRow[];
}

export function markKeyUsed(id: number): void {
  db.prepare("UPDATE api_keys SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
    .run(id);
}

/** Key 级错误（401/402/403 等）累计；达到 10 次后候选过滤会跳过该 Key。 */
export function bumpKeyFail(id: number): void {
  db.prepare("UPDATE api_keys SET fail_count = fail_count + 1 WHERE id = ?").run(id);
}

/** 调用成功即清零，避免偶发失败累积报废一把好 Key。 */
export function resetKeyFail(id: number): void {
  db.prepare("UPDATE api_keys SET fail_count = 0 WHERE id = ?").run(id);
}

export function setKeyStatus(id: number, status: "private" | "pool"): void {
  db.prepare(
    status === "pool"
      ? "UPDATE api_keys SET status = 'pool', donated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
      : "UPDATE api_keys SET status = 'private', donated_at = NULL WHERE id = ?",
  ).run(id);
}

export function deleteKey(id: number): void {
  db.prepare("DELETE FROM api_keys WHERE id = ?").run(id);
}

export function getPoolUsage(userId: number, day: string, kind: "pool"): number {
  const row = db
    .prepare("SELECT requests FROM pool_usage WHERE user_id = ? AND day = ? AND kind = ?")
    .get(userId, day, kind) as { requests: number } | undefined;
  return row?.requests ?? 0;
}

/**
 * 原子占位一条互助配额：单条 SQL 完成「检查上限 + 自增」，
 * 并发请求不会同时通过检查（靠 changes 判断是否抢到）。
 */
export function tryConsumePoolQuota(userId: number, day: string, limit: number): boolean {
  const r = db
    .prepare(
      `INSERT INTO pool_usage (user_id, day, kind, requests) VALUES (?, ?, 'pool', 1)
       ON CONFLICT (user_id, day, kind) DO UPDATE SET requests = requests + 1 WHERE requests < ?`,
    )
    .run(userId, day, limit);
  return Number(r.changes) > 0;
}

/** 占位后上游最终失败：把配额还回去。 */
export function refundPoolQuota(userId: number, day: string): void {
  db.prepare(
    "UPDATE pool_usage SET requests = requests - 1 " +
      "WHERE user_id = ? AND day = ? AND kind = 'pool' AND requests > 0",
  ).run(userId, day);
}

export function countPoolKeys(): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE status = 'pool'").get() as {
    n: number;
  };
  return row.n;
}

export function addLog(
  userId: number,
  role: "user" | "assistant",
  content: string,
  extra?: {
    provider?: string;
    source?: string;
    emotion?: string;
    intensity?: number;
    care?: string | null;
    promptTokens?: number | null;
    completionTokens?: number | null;
  },
): ChatLogRow {
  const r = db
    .prepare(
      `INSERT INTO chat_logs (user_id, role, content, provider, source, emotion, intensity, care, prompt_tokens, completion_tokens)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      userId,
      role,
      content,
      extra?.provider ?? null,
      extra?.source ?? null,
      extra?.emotion ?? null,
      extra?.intensity ?? null,
      extra?.care ?? null,
      extra?.promptTokens ?? null,
      extra?.completionTokens ?? null,
    );
  return db.prepare("SELECT * FROM chat_logs WHERE id = ?").get(r.lastInsertRowid) as unknown as ChatLogRow;
}

// ── 事务与生命周期 ──

/**
 * 同步事务包装：BEGIN IMMEDIATE 立即拿写锁，避免两头读后写造成的竞态。
 * fn 必须同步（node:sqlite 是同步 API）；抛错即回滚。
 */
export function withTx<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // 事务可能已被 SQLite 自动回滚，忽略二次回滚错误
    }
    throw e;
  }
}

/** 进程退出前关闭数据库（WAL checkpoint 并释放文件句柄）。 */
export function closeDb(): void {
  try {
    db.close();
  } catch {
    // 已关闭或仍有语句在途时忽略
  }
}
