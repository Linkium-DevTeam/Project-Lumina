import type { ArchiveRow, ChatLogRow, EmbedRow, KeyRow, LogExtra, MoodRow, UserRow } from "./rows.js";

/**
 * 存储端口：路由层唯一接触的数据库形态。
 *
 * 设计约束（正是"既要本地、又要 Cloudflare"的产物）：
 * 1. **全异步**——D1 只有异步 API；SQLite 实现用 async 包住同步调用，
 *    在本地几乎零成本，换来同一套路由代码。
 * 2. **不暴露回调式事务**——D1 没有交互式事务，`BEGIN … await … COMMIT`
 *    在单连接的 SQLite 上还会把并发请求卷进同一个事务。
 *    需要原子性的地方一律收敛成"领域方法"（commitTurn / donateKey），
 *    各自用 SQLite 事务或 D1 batch 实现。
 * 3. **不暴露 prepare**——避免路由层写 SQL，否则 D1 那边要跟着改一遍。
 */
export interface TurnInput {
  /** 本轮用户消息已落库的行 id；null 表示还没写（append 首次写入） */
  userLogId: number | null;
  content: string;
  /** 被本次重写替代的旧回复行 id：新回复成功后再删 */
  staleIds: number[];
}

export interface Store {
  /** 用于日志/诊断：当前后端类型 */
  readonly kind: "sqlite" | "d1";
  /** 建表 + 迁移；幂等，可重复调用 */
  init(): Promise<void>;
  /** 释放连接（D1 无操作） */
  close(): Promise<void>;

  // ── 用户 ──
  getUser(id: number): Promise<UserRow | undefined>;
  getUserByDevice(deviceId: string): Promise<UserRow | undefined>;
  createUser(
    deviceId: string,
    nickname: string,
    embedPresetId: string | null,
    deviceSecretHash: string | null,
  ): Promise<UserRow>;
  setUserDeviceSecret(userId: number, deviceSecretHash: string): Promise<void>;
  setUserEmbedPreset(userId: number, presetId: string | null): Promise<void>;
  setAidMode(userId: number, enabled: boolean): Promise<void>;

  // ── 嵌入预设 ──
  createEmbed(e: Omit<EmbedRow, "created_at">): Promise<EmbedRow>;
  getEmbed(id: string): Promise<EmbedRow | undefined>;
  /** 过期的临时预设视为不存在（惰性淘汰） */
  getEmbedLive(id: string): Promise<EmbedRow | undefined>;
  listEmbeds(): Promise<EmbedRow[]>;
  countLiveEmbeds(): Promise<number>;
  purgeExpiredEmbeds(): Promise<number>;
  findEmbedIdByManageHash(hash: string): Promise<string | null>;
  deleteEmbed(id: string): Promise<void>;

  // ── 钥匙 ──
  listKeys(ownerId: number): Promise<KeyRow[]>;
  getKey(id: number): Promise<KeyRow | undefined>;
  insertKey(k: {
    userId: number;
    provider: string;
    model: string;
    baseUrl: string | null;
    format: string;
    label: string;
    ciphertext: string;
  }): Promise<KeyRow>;
  listPoolKeys(provider?: string): Promise<KeyRow[]>;
  markKeyUsed(id: number): Promise<void>;
  /** Key 级错误累计；达到 10 次后候选过滤会跳过该 Key */
  bumpKeyFail(id: number): Promise<void>;
  resetKeyFail(id: number): Promise<void>;
  setKeyStatus(id: number, status: "private" | "pool"): Promise<void>;
  deleteKey(id: number): Promise<void>;
  countPoolKeys(): Promise<number>;
  /** 捐入互助池 + 记一条系统日志（同一原子单元） */
  donateKey(userId: number, keyId: number, note: string): Promise<void>;

  // ── 互助配额 ──
  getPoolUsage(userId: number, day: string): Promise<number>;
  /** 单条 SQL 完成「检查上限 + 自增」，并发下不会同时通过 */
  tryConsumePoolQuota(userId: number, day: string, limit: number): Promise<boolean>;
  refundPoolQuota(userId: number, day: string): Promise<void>;

  // ── 对话存档 ──
  addLog(userId: number, role: "user" | "assistant", content: string, extra?: LogExtra): Promise<ChatLogRow>;
  /** 最近 N 条助手情绪（给提示词做上下文） */
  recentMoods(userId: number, limit: number): Promise<string[]>;
  /** 某条之前的上下文，按时间正序 */
  historyBefore(userId: number, beforeId: number, limit: number): Promise<Array<{ role: "user" | "assistant"; content: string }>>;
  lastUserLog(userId: number): Promise<{ id: number; content: string } | undefined>;
  logIdsAfter(userId: number, id: number): Promise<number[]>;
  updateLogContent(id: number, content: string): Promise<void>;
  clearLogs(userId: number): Promise<number>;
  moodRows(userId: number, limit: number): Promise<MoodRow[]>;
  archiveRows(userId: number, limit: number): Promise<ArchiveRow[]>;
  /**
   * 一轮对话的原子收尾：补齐用户消息 → 删除被替代的旧回复 → 写入新回复。
   * 三步要么全成，要么全不成（旧答案不会因新回复失败而丢失）。
   */
  commitTurn(userId: number, turn: TurnInput, text: string, extra: LogExtra): Promise<ChatLogRow>;
}
