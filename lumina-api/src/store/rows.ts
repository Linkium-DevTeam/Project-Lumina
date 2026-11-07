/**
 * 行类型：与 SQLite / D1 的列一一对应。
 * 这里刻意不做 DTO 映射——路由层负责把 snake_case 转成 API 的 camelCase，
 * 存储层只保证"两边拿到的形状完全一样"。
 */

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

/** 落库时可选附带字段（情绪、来源、用量……）。 */
export interface LogExtra {
  provider?: string;
  source?: string;
  emotion?: string;
  intensity?: number;
  care?: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
}

/** 心情轨迹的最小投影。 */
export interface MoodRow {
  emotion: string | null;
  intensity: number | null;
  created_at: string;
}

/** 会话恢复用的存档投影。 */
export interface ArchiveRow {
  role: "user" | "assistant";
  content: string;
  care: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  created_at: string;
}
