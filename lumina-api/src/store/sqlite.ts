import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve, isAbsolute } from "node:path";
import { config } from "../config.js";
import type { Store } from "./port.js";
import { LEGACY_COLUMN_PATCHES, SCHEMA } from "./schema.js";
import type { ArchiveRow, ChatLogRow, EmbedRow, KeyRow, LogExtra, MoodRow, UserRow } from "./rows.js";

/**
 * node:sqlite 适配器：本地 / Docker / Cloudflare Containers 使用。
 *
 * 内部保持同步（单进程 + 本地文件，同步 API 最快），
 * 对外包一层 async 以对齐 D1。await 一个已完成的同步调用只多一次微任务，
 * 相比一次真实磁盘 IO 可以忽略。
 */

/** 校验并解析数据库文件路径：只允许常见路径字符，拒绝控制字符与 shell 元字符。 */
export function resolveDbPath(raw: string): string {
  if (!raw || raw.length > 1024) throw new Error("LUMINA_DB_PATH 配置非法");
  if (/[\0\r\n;&|`$<>]/.test(raw)) throw new Error("LUMINA_DB_PATH 含有非法字符");
  const p = isAbsolute(raw) ? raw : resolve(process.cwd(), raw);
  if (!/\.(db|sqlite|sqlite3)$/i.test(p)) {
    throw new Error("LUMINA_DB_PATH 必须以 .db / .sqlite / .sqlite3 结尾");
  }
  return p;
}

export const sqliteDb = (() => {
  const p = resolveDbPath(config.dbPath);
  // 数据目录不存在就建（宿主机只挂了一个卷也能起）
  mkdirSync(dirname(p), { recursive: true });
  return new DatabaseSync(p);
})();

// busy_timeout 必须最先设置：切 WAL 需要短暂独占锁，
// 多个测试/进程同时打开同一文件时，否则会立刻抛 "database is locked"。
sqliteDb.exec("PRAGMA busy_timeout = 5000;");
sqliteDb.exec("PRAGMA journal_mode = WAL;");
sqliteDb.exec("PRAGMA foreign_keys = ON;");

function run(sql: string): void {
  sqliteDb.prepare(sql).run();
}

function migrate(): void {
  for (const stmt of SCHEMA) run(stmt);
  for (const patch of LEGACY_COLUMN_PATCHES) {
    const cols = sqliteDb.prepare(`PRAGMA table_info(${patch.table})`).all() as Array<{ name: string }>;
    // 表刚建出来的（上次查询为空且表不存在）跳过即可
    if (cols.length === 0) continue;
    if (!cols.some((c) => c.name === patch.column)) run(patch.ddl);
  }
}

migrate();

/** 同步事务：BEGIN IMMEDIATE 立即拿写锁，避免两头读后写造成的竞态。 */
function withTx<T>(fn: () => T): T {
  sqliteDb.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    sqliteDb.exec("COMMIT");
    return result;
  } catch (e) {
    try {
      sqliteDb.exec("ROLLBACK");
    } catch {
      // 事务可能已被 SQLite 自动回滚，忽略二次回滚错误
    }
    throw e;
  }
}

/** 池候选一次最多取 8 把（按 last_used_at 轮转），避免一次请求遍历整池。 */
const POOL_CANDIDATE_LIMIT = 8;

function insertLogSync(
  userId: number,
  role: "user" | "assistant",
  content: string,
  extra?: LogExtra,
): ChatLogRow {
  const r = sqliteDb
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
  return sqliteDb
    .prepare("SELECT * FROM chat_logs WHERE id = ?")
    .get(r.lastInsertRowid) as unknown as ChatLogRow;
}

function setKeyStatusSync(id: number, status: "private" | "pool"): void {
  sqliteDb
    .prepare(
      status === "pool"
        ? "UPDATE api_keys SET status = 'pool', donated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
        : "UPDATE api_keys SET status = 'private', donated_at = NULL WHERE id = ?",
    )
    .run(id);
}

export function createSqliteStore(): Store {
  const s: Store = {
    kind: "sqlite",

    async init() {
      migrate();
    },

    async close() {
      try {
        sqliteDb.close();
      } catch {
        // 已关闭或仍有语句在途时忽略
      }
    },

    // ── 用户 ──
    async getUser(id) {
      return sqliteDb.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
    },
    async getUserByDevice(deviceId) {
      return sqliteDb.prepare("SELECT * FROM users WHERE device_id = ?").get(deviceId) as
        | UserRow
        | undefined;
    },
    async createUser(deviceId, nickname, embedPresetId, deviceSecretHash) {
      sqliteDb
        .prepare(
          "INSERT INTO users (device_id, nickname, embed_preset_id, device_secret) VALUES (?, ?, ?, ?)",
        )
        .run(deviceId, nickname, embedPresetId, deviceSecretHash);
      return sqliteDb.prepare("SELECT * FROM users WHERE device_id = ?").get(deviceId) as unknown as UserRow;
    },
    async setUserDeviceSecret(userId, hash) {
      sqliteDb.prepare("UPDATE users SET device_secret = ? WHERE id = ?").run(hash, userId);
    },
    async setUserEmbedPreset(userId, presetId) {
      sqliteDb.prepare("UPDATE users SET embed_preset_id = ? WHERE id = ?").run(presetId, userId);
    },
    async setAidMode(userId, enabled) {
      sqliteDb.prepare("UPDATE users SET aid_mode = ? WHERE id = ?").run(enabled ? 1 : 0, userId);
    },

    // ── 嵌入预设 ──
    async createEmbed(e) {
      sqliteDb
        .prepare(
          "INSERT INTO embeds (id, label, provider, model, base_url, format, ciphertext, greeting, manage_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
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
      return sqliteDb.prepare("SELECT * FROM embeds WHERE id = ?").get(e.id) as unknown as EmbedRow;
    },
    async getEmbed(id) {
      return sqliteDb.prepare("SELECT * FROM embeds WHERE id = ?").get(id) as EmbedRow | undefined;
    },
    async getEmbedLive(id) {
      const e = sqliteDb.prepare("SELECT * FROM embeds WHERE id = ?").get(id) as
        | EmbedRow
        | undefined;
      if (!e) return undefined;
      if (e.expires_at && new Date(e.expires_at).getTime() <= Date.now()) return undefined;
      return e;
    },
    async listEmbeds() {
      return sqliteDb
        .prepare("SELECT * FROM embeds ORDER BY created_at DESC")
        .all() as unknown as EmbedRow[];
    },
    async countLiveEmbeds() {
      // 只统计匿名临时预设（admin 创建的永久预设不受临时上限约束）
      const row = sqliteDb
        .prepare("SELECT COUNT(*) AS n FROM embeds WHERE expires_at IS NOT NULL AND expires_at > ?")
        .get(new Date().toISOString()) as { n: number };
      return row.n;
    },
    async purgeExpiredEmbeds() {
      const r = sqliteDb
        .prepare("DELETE FROM embeds WHERE expires_at IS NOT NULL AND expires_at <= ?")
        .run(new Date().toISOString());
      return Number(r.changes);
    },
    async findEmbedIdByManageHash(hash) {
      const row = sqliteDb
        .prepare("SELECT id FROM embeds WHERE manage_hash = ?")
        .get(hash) as { id: string } | undefined;
      return row?.id ?? null;
    },
    async deleteEmbed(id) {
      sqliteDb.prepare("DELETE FROM embeds WHERE id = ?").run(id);
    },

    // ── 钥匙 ──
    async listKeys(ownerId) {
      return sqliteDb
        .prepare("SELECT * FROM api_keys WHERE owner_id = ? ORDER BY id")
        .all(ownerId) as unknown as KeyRow[];
    },
    async getKey(id) {
      return sqliteDb.prepare("SELECT * FROM api_keys WHERE id = ?").get(id) as KeyRow | undefined;
    },
    async insertKey(k) {
      const r = sqliteDb
        .prepare(
          "INSERT INTO api_keys (owner_id, provider, model, base_url, format, label, ciphertext) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(k.userId, k.provider, k.model, k.baseUrl, k.format, k.label, k.ciphertext);
      return sqliteDb.prepare("SELECT * FROM api_keys WHERE id = ?").get(r.lastInsertRowid) as unknown as KeyRow;
    },
    async listPoolKeys(provider) {
      if (provider) {
        return sqliteDb
          .prepare(
            "SELECT * FROM api_keys WHERE status = 'pool' AND provider = ? " +
              "ORDER BY last_used_at IS NOT NULL, last_used_at, id LIMIT ?",
          )
          .all(provider, POOL_CANDIDATE_LIMIT) as unknown as KeyRow[];
      }
      return sqliteDb
        .prepare(
          "SELECT * FROM api_keys WHERE status = 'pool' " +
            "ORDER BY last_used_at IS NOT NULL, last_used_at, id LIMIT ?",
        )
        .all(POOL_CANDIDATE_LIMIT) as unknown as KeyRow[];
    },
    async markKeyUsed(id) {
      sqliteDb
        .prepare("UPDATE api_keys SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?")
        .run(id);
    },
    async bumpKeyFail(id) {
      sqliteDb.prepare("UPDATE api_keys SET fail_count = fail_count + 1 WHERE id = ?").run(id);
    },
    async resetKeyFail(id) {
      sqliteDb.prepare("UPDATE api_keys SET fail_count = 0 WHERE id = ?").run(id);
    },
    async setKeyStatus(id, status) {
      setKeyStatusSync(id, status);
    },
    async deleteKey(id) {
      sqliteDb.prepare("DELETE FROM api_keys WHERE id = ?").run(id);
    },
    async countPoolKeys() {
      const row = sqliteDb.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE status = 'pool'").get() as {
        n: number;
      };
      return row.n;
    },
    async donateKey(userId, keyId, note) {
      withTx(() => {
        setKeyStatusSync(keyId, "pool");
        insertLogSync(userId, "assistant", note, { source: "pool" });
      });
    },

    // ── 互助配额 ──
    async getPoolUsage(userId, day) {
      const row = sqliteDb
        .prepare("SELECT requests FROM pool_usage WHERE user_id = ? AND day = ? AND kind = 'pool'")
        .get(userId, day) as { requests: number } | undefined;
      return row?.requests ?? 0;
    },
    async tryConsumePoolQuota(userId, day, limit) {
      const r = sqliteDb
        .prepare(
          `INSERT INTO pool_usage (user_id, day, kind, requests) VALUES (?, ?, 'pool', 1)
           ON CONFLICT (user_id, day, kind) DO UPDATE SET requests = requests + 1 WHERE requests < ?`,
        )
        .run(userId, day, limit);
      return Number(r.changes) > 0;
    },
    async refundPoolQuota(userId, day) {
      sqliteDb
        .prepare(
          "UPDATE pool_usage SET requests = requests - 1 " +
            "WHERE user_id = ? AND day = ? AND kind = 'pool' AND requests > 0",
        )
        .run(userId, day);
    },

    // ── 对话存档 ──
    async addLog(userId, role, content, extra) {
      return insertLogSync(userId, role, content, extra);
    },
    async recentMoods(userId, limit) {
      const rows = sqliteDb
        .prepare(
          "SELECT emotion FROM chat_logs WHERE user_id = ? AND role = 'assistant' AND emotion IS NOT NULL ORDER BY id DESC LIMIT ?",
        )
        .all(userId, limit) as Array<{ emotion: string }>;
      return rows.map((r) => r.emotion);
    },
    async historyBefore(userId, beforeId, limit) {
      const rows = sqliteDb
        .prepare(
          "SELECT role, content FROM chat_logs WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT ?",
        )
        .all(userId, beforeId, limit) as Array<{ role: "user" | "assistant"; content: string }>;
      return rows.reverse();
    },
    async lastUserLog(userId) {
      return sqliteDb
        .prepare(
          "SELECT id, content FROM chat_logs WHERE user_id = ? AND role = 'user' ORDER BY id DESC LIMIT 1",
        )
        .get(userId) as { id: number; content: string } | undefined;
    },
    async logIdsAfter(userId, id) {
      const rows = sqliteDb
        .prepare("SELECT id FROM chat_logs WHERE user_id = ? AND id > ?")
        .all(userId, id) as Array<{ id: number }>;
      return rows.map((r) => r.id);
    },
    async updateLogContent(id, content) {
      sqliteDb.prepare("UPDATE chat_logs SET content = ? WHERE id = ?").run(content, id);
    },
    async clearLogs(userId) {
      const info = sqliteDb.prepare("DELETE FROM chat_logs WHERE user_id = ?").run(userId);
      return Number(info.changes ?? 0);
    },
    async moodRows(userId, limit) {
      return sqliteDb
        .prepare(
          "SELECT emotion, intensity, created_at FROM chat_logs " +
            "WHERE user_id = ? AND role = 'assistant' AND emotion IS NOT NULL " +
            "ORDER BY id DESC LIMIT ?",
        )
        .all(userId, limit) as unknown as MoodRow[];
    },
    async archiveRows(userId, limit) {
      const rows = sqliteDb
        .prepare(
          "SELECT role, content, care, prompt_tokens, completion_tokens, created_at FROM chat_logs " +
            "WHERE user_id = ? ORDER BY id DESC LIMIT ?",
        )
        .all(userId, limit) as unknown as ArchiveRow[];
      return rows.reverse();
    },
    async commitTurn(userId, turn, text, extra) {
      return withTx(() => {
        if (turn.userLogId === null) insertLogSync(userId, "user", turn.content);
        const del = sqliteDb.prepare("DELETE FROM chat_logs WHERE id = ? AND user_id = ?");
        for (const id of turn.staleIds) del.run(id, userId);
        return insertLogSync(userId, "assistant", text, extra);
      });
    },
  };

  return s;
}
