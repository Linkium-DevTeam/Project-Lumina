import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { addLog, db, withTx, type ChatLogRow } from "../db.js";
import { Errors } from "../errors.js";
import { RateLimiter } from "../ratelimit.js";
import { buildSystemPrompt } from "../persona.js";
import { parseReply, visibleSoFar } from "../emotion.js";
import { routeAndCall, routeAndStream, type RouteMeta } from "../router.js";
import { isClientAbort, type ChatMessage } from "../provider.js";
import { isEmotion } from "../types.js";
import type { Usage } from "../types.js";
import type { Env } from "../env.js";
import { requireAuth } from "./auth.js";

export const chatRoutes = new Hono<Env>();

/** 导出以便测试在同一进程里重置配额（生产代码不应调用 reset）。 */
export const chatLimiter = new RateLimiter(20, 8); // 每分钟 20 条，突发 8

const MAX_MESSAGE = 4000;
const MAX_HISTORY = 16;

/**
 * append：普通新消息
 * regenerate：把最后一条助手回复丢掉，用同一条用户消息重新生成
 * edit：改写最后一条用户消息（旧回复一并丢弃）后重新生成
 */
type TurnMode = "append" | "regenerate" | "edit";

interface ChatBody {
  message: string;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  provider?: string;
  mode: TurnMode;
}

interface RawChatBody {
  message?: unknown;
  history?: unknown;
  provider?: unknown;
  mode?: unknown;
}

function parseBody(raw: unknown): ChatBody {
  const b = (raw ?? {}) as RawChatBody;

  let mode: TurnMode = "append";
  if (b.mode !== undefined) {
    if (b.mode !== "append" && b.mode !== "regenerate" && b.mode !== "edit") {
      throw Errors.badRequest("mode 非法");
    }
    mode = b.mode;
  }

  // regenerate 沿用库里的原始提问，客户端不必重发；其余模式 message 必填
  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (mode !== "regenerate" && !message) {
    throw Errors.badRequest("message 必填");
  }
  if (message.length > MAX_MESSAGE) {
    throw Errors.badRequest(`message 最长 ${MAX_MESSAGE} 字符`);
  }

  let provider: string | undefined;
  if (b.provider !== undefined) {
    if (typeof b.provider !== "string" || b.provider.length > 32) {
      throw Errors.badRequest("provider 非法");
    }
    provider = b.provider;
  }
  const rawHistory = Array.isArray(b.history) ? b.history.slice(-MAX_HISTORY) : [];
  const history: ChatBody["history"] = [];
  for (const h of rawHistory) {
    const item = h as { role?: unknown; content?: unknown };
    if (
      !item ||
      (item.role !== "user" && item.role !== "assistant") ||
      typeof item.content !== "string" ||
      item.content.length > MAX_MESSAGE
    ) {
      throw Errors.badRequest("history 格式非法");
    }
    history.push({ role: item.role, content: item.content });
  }
  return { message, history, provider, mode };
}

function buildMessages(
  userId: number,
  nickname: string,
  history: ChatBody["history"],
  message: string,
): ChatMessage[] {
  const recentMoods = (
    db
      .prepare(
        "SELECT emotion FROM chat_logs WHERE user_id = ? AND role = 'assistant' AND emotion IS NOT NULL ORDER BY id DESC LIMIT 3",
      )
      .all(userId) as Array<{ emotion: string }>
  )
    .map((r) => r.emotion)
    .filter(isEmotion);

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: buildSystemPrompt(nickname, recentMoods, {
        turnCount: Math.floor(history.length / 2) + 1,
        hour: new Date().getHours(),
      }),
    },
    ...history.map((h) => ({ role: h.role, content: h.content }) as ChatMessage),
    { role: "user", content: message },
  ];
  return messages;
}

/** 从落库记录里取某条之前的上下文（比客户端上传的 history 可信）。 */
function historyFromDb(userId: number, beforeId: number): ChatBody["history"] {
  const rows = db
    .prepare(
      "SELECT role, content FROM chat_logs WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT ?",
    )
    .all(userId, beforeId, MAX_HISTORY) as ChatBody["history"];
  return rows.reverse();
}

interface PreparedTurn {
  messages: ChatMessage[];
  /** 本轮的用户消息是否已经存在于库里（regenerate / edit 时不重复写） */
  userLogId: number | null;
  /** 被本次重写替代的旧回复行 id——等新回复成功生成后再删，失败不至于把旧答案弄丢 */
  staleIds: number[];
  content: string;
}

/**
 * 组装本轮上下文。append 用客户端 history；regenerate / edit 以服务端记录为准，
 * 并把被替代的旧回复记为待删，避免同一问留下两条答案。
 */
function prepareTurn(userId: number, nickname: string, body: ChatBody): PreparedTurn {
  if (body.mode === "append") {
    return {
      messages: buildMessages(userId, nickname, body.history, body.message),
      userLogId: null,
      staleIds: [],
      content: body.message,
    };
  }

  const lastUser = db
    .prepare(
      "SELECT id, content FROM chat_logs WHERE user_id = ? AND role = 'user' ORDER BY id DESC LIMIT 1",
    )
    .get(userId) as { id: number; content: string } | undefined;
  if (!lastUser) throw Errors.badRequest("还没有可以重新生成的对话");

  const content = body.mode === "edit" ? body.message : lastUser.content;
  const staleIds = (
    db
      .prepare("SELECT id FROM chat_logs WHERE user_id = ? AND id > ?")
      .all(userId, lastUser.id) as Array<{ id: number }>
  ).map((r) => r.id);

  if (body.mode === "edit") {
    db.prepare("UPDATE chat_logs SET content = ? WHERE id = ?").run(content, lastUser.id);
  }

  return {
    // 历史必须在删除旧回复之前取：它描述的是"这条提问之前"的上下文
    messages: buildMessages(userId, nickname, historyFromDb(userId, lastUser.id), content),
    userLogId: lastUser.id,
    staleIds,
    content,
  };
}

/** 生成成功后落库：清掉被替代的旧回复，再写入新回复（同一事务，不会只成一半）。 */
function commitAssistantLog(
  userId: number,
  turn: PreparedTurn,
  text: string,
  meta: { provider?: string; source?: string },
  mood: { emotion: string; intensity: number },
  care: unknown,
  usage: Usage | null,
): ChatLogRow {
  return withTx(() => {
    if (turn.userLogId === null) addLog(userId, "user", turn.content);
    const del = db.prepare("DELETE FROM chat_logs WHERE id = ? AND user_id = ?");
    for (const id of turn.staleIds) del.run(id, userId);
    return addLog(userId, "assistant", text, {
      provider: meta.provider,
      source: meta.source,
      emotion: mood.emotion,
      intensity: mood.intensity,
      care: care ? JSON.stringify(care) : null,
      promptTokens: usage?.promptTokens ?? null,
      completionTokens: usage?.completionTokens ?? null,
    });
  });
}

function routeContext(c: import("hono").Context<Env>, body: ChatBody) {
  const user = c.get("user");
  return {
    userId: user.id,
    aidMode: user.aid_mode === 1,
    preferredProvider: body.provider ?? null,
    embedPresetId: user.embed_preset_id,
  };
}

chatRoutes.use("*", requireAuth());

/** 清空当前用户的对话存档（"新的开始"）。心情轨迹随之清空，身份与钥匙不受影响。 */
chatRoutes.delete("/history", (c) => {
  const user = c.get("user");
  const info = db.prepare("DELETE FROM chat_logs WHERE user_id = ?").run(user.id);
  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: { cleared: Number(info.changes ?? 0) },
  });
});

/** 非流式对话（兼容旧协议 / 简单集成）。 */
chatRoutes.post("/", async (c) => {
  const user = c.get("user");
  chatLimiter.take(`chat:${user.id}`);
  const body = parseBody(await c.req.json().catch(() => null));
  const turn = prepareTurn(user.id, user.nickname, body);

  const result = await routeAndCall(routeContext(c, body), turn.messages, c.req.raw.signal);
  const { text, mood, care } = parseReply(result.text);

  commitAssistantLog(user.id, turn, text, result.meta, mood, care, result.usage);

  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: {
      text,
      mood,
      care,
      provider: result.meta.provider,
      model: result.meta.model,
      source: result.meta.source,
      usage: result.usage,
    },
  });
});

/** 流式对话：SSE。事件序列 meta → delta* → mood → done。 */
chatRoutes.post("/stream", async (c) => {
  const user = c.get("user");
  chatLimiter.take(`chat:${user.id}`);
  const body = parseBody(await c.req.json().catch(() => null));
  const turn = prepareTurn(user.id, user.nickname, body);
  const ctx = routeContext(c, body);

  // 先落用户消息（断流也不会丢掉用户说过的话）；记下 id 避免收尾时重复写入
  if (turn.userLogId === null) turn.userLogId = addLog(user.id, "user", turn.content).id;

  return streamSSE(c, async (sse) => {
    let meta: RouteMeta | null = null;
    let usage: Usage | null = null;
    let full = "";
    let sent = "";
    let closed = false;
    let deltaSent = false;
    c.req.raw.signal.addEventListener("abort", () => {
      closed = true;
    });
    try {
      for await (const ev of routeAndStream(ctx, turn.messages, c.req.raw.signal)) {
        if (closed) break;
        if (ev.type === "meta") {
          meta = ev.meta;
          await sse.writeSSE({ event: "meta", data: JSON.stringify(ev.meta) });
        } else if (ev.type === "usage") {
          // 不单独发事件：用量属于"本轮结果"，跟 done 一起给，少一条 SSE
          usage = ev.usage;
        } else if (ev.type === "delta") {
          full += ev.text;
          const vis = visibleSoFar(full);
          if (vis.length > sent.length) {
            const chunk = vis.slice(sent.length);
            sent = vis;
            deltaSent = true;
            await sse.writeSSE({ event: "delta", data: JSON.stringify({ text: chunk }) });
          }
        }
      }
      // 客户端已断开：不落库半截回复，也不补发 mood/done
      if (closed) return;

      const { text, mood, care } = parseReply(full);
      await sse.writeSSE({ event: "mood", data: JSON.stringify(mood) });
      if (care) {
        await sse.writeSSE({ event: "care", data: JSON.stringify(care) });
      }

      const log = commitAssistantLog(
        user.id,
        turn,
        text,
        {
          provider: meta?.provider,
          source: meta?.source,
        },
        mood,
        care,
        usage,
      );
      await sse.writeSSE({
        event: "done",
        data: JSON.stringify({
          provider: meta?.provider ?? null,
          model: meta?.model ?? null,
          source: meta?.source ?? null,
          messageId: log.id,
          text,
          care,
          usage,
        }),
      });
    } catch (e) {
      // 客户端主动断开：连接本来就没人在听，静默结束
      if (isClientAbort(e) || closed) return;

      if (deltaSent) {
        // 已经吐过正文：不能再降级或落库半截文本，只能告知中断
        await sse.writeSSE({
          event: "error",
          data: JSON.stringify({ code: "UPSTREAM_INTERRUPTED", message: "上游连接中断，请重试" }),
        }).catch(() => {});
        return;
      }

      const be = e as { code?: string; message?: string };
      await sse.writeSSE({
        event: "error",
        data: JSON.stringify({
          code: be.code ?? "INTERNAL",
          message: be.message ?? "服务异常",
        }),
      }).catch(() => {});
    }
  });
});
