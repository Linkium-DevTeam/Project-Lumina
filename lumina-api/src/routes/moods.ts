import { Hono } from "hono";
import { db } from "../db.js";
import type { Emotion } from "../types.js";
import type { Env } from "../env.js";
import { requireAuth } from "./auth.js";

export const moodRoutes = new Hono<Env>();

moodRoutes.use("*", requireAuth());

/** limit 解析：非数字（NaN）一律回退默认值，避免 SQL 参数变 NaN。 */
function parseLimit(raw: string | undefined, fallback: number, max: number): number {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(1, n));
}

/** 最近 N 条助手消息的情绪轨迹——光球"心情条纹"的数据源。 */
moodRoutes.get("/", (c) => {
  const userId = c.get("userId");
  const limit = parseLimit(c.req.query("limit"), 24, 60);
  const rows = db
    .prepare(
      "SELECT emotion, intensity, created_at FROM chat_logs " +
        "WHERE user_id = ? AND role = 'assistant' AND emotion IS NOT NULL " +
        "ORDER BY id DESC LIMIT ?",
    )
    .all(userId, limit) as Array<{ emotion: string; intensity: number; created_at: string }>;

  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: {
      moods: rows
        .filter((r) => r.emotion)
        .map((r) => ({
          emotion: r.emotion as Emotion,
          intensity: r.intensity ?? 0.5,
          at: r.created_at,
        }))
        .reverse(),
    },
  });
});

/** 对话存档（文本），供客户端会话恢复；内容明文仅限本人读取。 */
moodRoutes.get("/logs", (c) => {
  const userId = c.get("userId");
  const limit = parseLimit(c.req.query("limit"), 50, 200);
  const rows = db
    .prepare(
      "SELECT role, content, care, prompt_tokens, completion_tokens, created_at FROM chat_logs " +
        "WHERE user_id = ? ORDER BY id DESC LIMIT ?",
    )
    .all(userId, limit) as Array<{
    role: "user" | "assistant";
    content: string;
    care: string | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    created_at: string;
  }>;
  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: {
      logs: rows.reverse().map((r) => ({
        role: r.role,
        content: r.content,
        care: r.care ? safeParseCare(r.care) : null,
        // 只有助手回复带用量；早于该功能的历史记录与不报用量的上游为 null
        usage:
          r.prompt_tokens === null && r.completion_tokens === null
            ? null
            : {
                promptTokens: r.prompt_tokens ?? 0,
                completionTokens: r.completion_tokens ?? 0,
              },
      })),
    },
  });
});

function safeParseCare(raw: string): { level: "gentle" | "urgent"; minor?: boolean } | null {
  try {
    const obj = JSON.parse(raw) as { level?: unknown; minor?: unknown };
    if (obj.level !== "gentle" && obj.level !== "urgent") return null;
    return { level: obj.level, ...(obj.minor === true ? { minor: true } : {}) };
  } catch {
    return null;
  }
}
