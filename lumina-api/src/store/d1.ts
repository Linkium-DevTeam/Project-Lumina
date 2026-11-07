import type { Store } from "./port.js";
import { SCHEMA } from "./schema.js";
import type { ArchiveRow, ChatLogRow, EmbedRow, KeyRow, LogExtra, MoodRow, UserRow } from "./rows.js";

/**
 * D1 适配器：Cloudflare Workers 直接运行（不需要容器）。
 *
 * 与 SQLite 实现的差异只有两处，都收敛在本文件里：
 * 1. 所有调用都是异步的一次网络往返（同源内部的 D1 绑定，延迟通常 1~5ms）。
 * 2. 没有交互式事务，只能用 `batch()` 表达"一批原子语句"。
 *    因此 `commitTurn` / `donateKey` 在这里是"拼语句 → batch → 回查"，
 *    而不是回调式 BEGIN/COMMIT。
 */

/** 仅描述用到的 D1 表面，避免把 workers-types 变成运行时依赖。 */
export interface D1ResultLike<T = unknown> {
  results?: T[];
  success: boolean;
  meta?: { changes?: number; last_row_id?: number };
}

export interface D1StmtLike {
  bind(...values: unknown[]): D1StmtLike;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<D1ResultLike<T>>;
  run(): Promise<D1ResultLike>;
}

export interface D1Like {
  prepare(sql: string): D1StmtLike;
  batch(stmts: D1StmtLike[]): Promise<D1ResultLike[]>;
}

/** 池候选一次最多取 8 把（与 SQLite 侧保持一致） */
const POOL_CANDIDATE_LIMIT = 8;

export function createD1Store(db: D1Like): Store {
  const first = async <T>(sql: string, ...args: unknown[]): Promise<T | undefined> => {
    const row = await db
      .prepare(sql)
      .bind(...args)
      .first<T>();
    return row ?? undefined;
  };

  const all = async <T>(sql: string, ...args: unknown[]): Promise<T[]> => {
    const res = await db
      .prepare(sql)
      .bind(...args)
      .all<T>();
    return res.results ?? [];
  };

  const run = async (sql: string, ...args: unknown[]): Promise<{ changes: number; lastRowId: number }> => {
    const res = await db
      .prepare(sql)
      .bind(...args)
      .run();
    return {
      changes: Number(res.meta?.changes ?? 0),
      lastRowId: Number(res.meta?.last_row_id ?? 0),
    };
  };

  const logInsert = (userId: number, role: "user" | "assistant", content: string, extra?: LogExtra) =>
    db
      .prepare(
        `INSERT INTO chat_logs (user_id, role, content, provider, source, emotion, intensity, care, prompt_tokens, completion_tokens)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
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

  const getLog = async (id: number): Promise<ChatLogRow> => {
    const row = await first<ChatLogRow>("SELECT * FROM chat_logs WHERE id = ?", id);
    if (!row) throw new Error("[lumina] 写入后回查对话记录失败");
    return row;
  };

  return {
    kind: "d1",

    async init() {
      // 单个 batch = 一次往返；全部 IF NOT EXISTS，重复执行无副作用
      await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
    },

    async close() {
      // D1 由平台托管连接，无需释放
    },

    // ── 用户 ──
    async getUser(id) {
      return first<UserRow>("SELECT * FROM users WHERE id = ?", id);
    },
    async getUserByDevice(deviceId) {
      return first<UserRow>("SELECT * FROM users WHERE device_id = ?", deviceId);
    },
    async createUser(deviceId, nickname, embedPresetId, deviceSecretHash) {
      await run(
        "INSERT INTO users (device_id, nickname, embed_preset_id, device_secret) VALUES (?, ?, ?, ?)",
        deviceId,
        nickname,
        embedPresetId,
        deviceSecretHash,
      );
      const user = await first<UserRow>("SELECT * FROM users WHERE device_id = ?", deviceId);
      if (!user) throw new Error("[lumina] 创建用户后回查失败");
      return user;
    },
    async setUserDeviceSecret(userId, hash) {
      await run("UPDATE users SET device_secret = ? WHERE id = ?", hash, userId);
    },
    async setUserEmbedPreset(userId, presetId) {
      await run("UPDATE users SET embed_preset_id = ? WHERE id = ?", presetId, userId);
    },
    async setAidMode(userId, enabled) {
      await run("UPDATE users SET aid_mode = ? WHERE id = ?", enabled ? 1 : 0, userId);
    },

    // ── 嵌入预设 ──
    async createEmbed(e) {
      await run(
        "INSERT INTO embeds (id, label, provider, model, base_url, format, ciphertext, greeting, manage_hash, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
      const row = await first<EmbedRow>("SELECT * FROM embeds WHERE id = ?", e.id);
      if (!row) throw new Error("[lumina] 创建预设后回查失败");
      return row;
    },
    async getEmbed(id) {
      return first<EmbedRow>("SELECT * FROM embeds WHERE id = ?", id);
    },
    async getEmbedLive(id) {
      const e = await first<EmbedRow>("SELECT * FROM embeds WHERE id = ?", id);
      if (!e) return undefined;
      if (e.expires_at && new Date(e.expires_at).getTime() <= Date.now()) return undefined;
      return e;
    },
    async listEmbeds() {
      return all<EmbedRow>("SELECT * FROM embeds ORDER BY created_at DESC");
    },
    async countLiveEmbeds() {
      const row = await first<{ n: number }>(
        "SELECT COUNT(*) AS n FROM embeds WHERE expires_at IS NOT NULL AND expires_at > ?",
        new Date().toISOString(),
      );
      return Number(row?.n ?? 0);
    },
    async purgeExpiredEmbeds() {
      const r = await run(
        "DELETE FROM embeds WHERE expires_at IS NOT NULL AND expires_at <= ?",
        new Date().toISOString(),
      );
      return r.changes;
    },
    async findEmbedIdByManageHash(hash) {
      const row = await first<{ id: string }>("SELECT id FROM embeds WHERE manage_hash = ?", hash);
      return row?.id ?? null;
    },
    async deleteEmbed(id) {
      await run("DELETE FROM embeds WHERE id = ?", id);
    },

    // ── 钥匙 ──
    async listKeys(ownerId) {
      return all<KeyRow>("SELECT * FROM api_keys WHERE owner_id = ? ORDER BY id", ownerId);
    },
    async getKey(id) {
      return first<KeyRow>("SELECT * FROM api_keys WHERE id = ?", id);
    },
    async insertKey(k) {
      const r = await run(
        "INSERT INTO api_keys (owner_id, provider, model, base_url, format, label, ciphertext) VALUES (?, ?, ?, ?, ?, ?, ?)",
        k.userId,
        k.provider,
        k.model,
        k.baseUrl,
        k.format,
        k.label,
        k.ciphertext,
      );
      const row = await first<KeyRow>("SELECT * FROM api_keys WHERE id = ?", r.lastRowId);
      if (!row) throw new Error("[lumina] 创建 Key 后回查失败");
      return row;
    },
    async listPoolKeys(provider) {
      if (provider) {
        return all<KeyRow>(
          "SELECT * FROM api_keys WHERE status = 'pool' AND provider = ? " +
            "ORDER BY last_used_at IS NOT NULL, last_used_at, id LIMIT ?",
          provider,
          POOL_CANDIDATE_LIMIT,
        );
      }
      return all<KeyRow>(
        "SELECT * FROM api_keys WHERE status = 'pool' " +
          "ORDER BY last_used_at IS NOT NULL, last_used_at, id LIMIT ?",
        POOL_CANDIDATE_LIMIT,
      );
    },
    async markKeyUsed(id) {
      await run("UPDATE api_keys SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", id);
    },
    async bumpKeyFail(id) {
      await run("UPDATE api_keys SET fail_count = fail_count + 1 WHERE id = ?", id);
    },
    async resetKeyFail(id) {
      await run("UPDATE api_keys SET fail_count = 0 WHERE id = ?", id);
    },
    async setKeyStatus(id, status) {
      await run(
        status === "pool"
          ? "UPDATE api_keys SET status = 'pool', donated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
          : "UPDATE api_keys SET status = 'private', donated_at = NULL WHERE id = ?",
        id,
      );
    },
    async deleteKey(id) {
      await run("DELETE FROM api_keys WHERE id = ?", id);
    },
    async countPoolKeys() {
      const row = await first<{ n: number }>("SELECT COUNT(*) AS n FROM api_keys WHERE status = 'pool'");
      return Number(row?.n ?? 0);
    },
    async donateKey(userId, keyId, note) {
      // 改状态与系统提示日志同批：不允许"进了池却没有记录"的中间态
      await db.batch([
        db
          .prepare(
            "UPDATE api_keys SET status = 'pool', donated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
          )
          .bind(keyId),
        logInsert(userId, "assistant", note, { source: "pool" }),
      ]);
    },

    // ── 互助配额 ──
    async getPoolUsage(userId, day) {
      const row = await first<{ requests: number }>(
        "SELECT requests FROM pool_usage WHERE user_id = ? AND day = ? AND kind = 'pool'",
        userId,
        day,
      );
      return Number(row?.requests ?? 0);
    },
    async tryConsumePoolQuota(userId, day, limit) {
      // 单条语句本身就原子：并发请求不会同时通过 `requests < limit` 的判断
      const r = await run(
        `INSERT INTO pool_usage (user_id, day, kind, requests) VALUES (?, ?, 'pool', 1)
         ON CONFLICT (user_id, day, kind) DO UPDATE SET requests = requests + 1 WHERE requests < ?`,
        userId,
        day,
        limit,
      );
      return r.changes > 0;
    },
    async refundPoolQuota(userId, day) {
      await run(
        "UPDATE pool_usage SET requests = requests - 1 " +
          "WHERE user_id = ? AND day = ? AND kind = 'pool' AND requests > 0",
        userId,
        day,
      );
    },

    // ── 对话存档 ──
    async addLog(userId, role, content, extra) {
      const r = await run(
        `INSERT INTO chat_logs (user_id, role, content, provider, source, emotion, intensity, care, prompt_tokens, completion_tokens)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      return getLog(r.lastRowId);
    },
    async recentMoods(userId, limit) {
      const rows = await all<{ emotion: string }>(
        "SELECT emotion FROM chat_logs WHERE user_id = ? AND role = 'assistant' AND emotion IS NOT NULL ORDER BY id DESC LIMIT ?",
        userId,
        limit,
      );
      return rows.map((r) => r.emotion);
    },
    async historyBefore(userId, beforeId, limit) {
      const rows = await all<{ role: "user" | "assistant"; content: string }>(
        "SELECT role, content FROM chat_logs WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT ?",
        userId,
        beforeId,
        limit,
      );
      return rows.reverse();
    },
    async lastUserLog(userId) {
      return first<{ id: number; content: string }>(
        "SELECT id, content FROM chat_logs WHERE user_id = ? AND role = 'user' ORDER BY id DESC LIMIT 1",
        userId,
      );
    },
    async logIdsAfter(userId, id) {
      const rows = await all<{ id: number }>(
        "SELECT id FROM chat_logs WHERE user_id = ? AND id > ?",
        userId,
        id,
      );
      return rows.map((r) => r.id);
    },
    async updateLogContent(id, content) {
      await run("UPDATE chat_logs SET content = ? WHERE id = ?", content, id);
    },
    async clearLogs(userId) {
      const r = await run("DELETE FROM chat_logs WHERE user_id = ?", userId);
      return r.changes;
    },
    async moodRows(userId, limit) {
      return all<MoodRow>(
        "SELECT emotion, intensity, created_at FROM chat_logs " +
          "WHERE user_id = ? AND role = 'assistant' AND emotion IS NOT NULL " +
          "ORDER BY id DESC LIMIT ?",
        userId,
        limit,
      );
    },
    async archiveRows(userId, limit) {
      const rows = await all<ArchiveRow>(
        "SELECT role, content, care, prompt_tokens, completion_tokens, created_at FROM chat_logs " +
          "WHERE user_id = ? ORDER BY id DESC LIMIT ?",
        userId,
        limit,
      );
      return rows.reverse();
    },
    async commitTurn(userId, turn, text, extra) {
      const stmts: D1StmtLike[] = [];
      if (turn.userLogId === null) stmts.push(logInsert(userId, "user", turn.content));
      for (const id of turn.staleIds) {
        stmts.push(db.prepare("DELETE FROM chat_logs WHERE id = ? AND user_id = ?").bind(id, userId));
      }
      stmts.push(logInsert(userId, "assistant", text, extra));
      const results = await db.batch(stmts);
      const last = results[results.length - 1];
      return getLog(Number(last?.meta?.last_row_id ?? 0));
    },
  };
}
