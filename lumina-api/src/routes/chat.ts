import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { store } from "../store/index.js";
import type { ChatLogRow, LogExtra } from "../store/rows.js";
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
const MAX_MEMORIES = 8;
const MAX_MEMORY_LEN = 100;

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
  memories?: string[];
}

interface RawChatBody {
  message?: unknown;
  history?: unknown;
  provider?: unknown;
  mode?: unknown;
  memories?: unknown;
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

  let memories: string[] | undefined;
  if (b.memories !== undefined) {
    if (!Array.isArray(b.memories)) throw Errors.badRequest("memories 格式非法");
    memories = [];
    for (const m of b.memories.slice(0, MAX_MEMORIES)) {
      if (typeof m !== "string") throw Errors.badRequest("memories 格式非法");
      const clean = m.replace(/[\r\n]+/g, " ").trim();
      if (!clean) continue;
      if (clean.length > MAX_MEMORY_LEN) {
        throw Errors.badRequest(`单条记忆最长 ${MAX_MEMORY_LEN} 字符`);
      }
      memories.push(clean);
    }
  }

  return { message, history, provider, mode, memories };
}

async function buildMessages(
  userId: number,
  nickname: string,
  history: ChatBody["history"],
  message: string,
  memories?: string[],
): Promise<ChatMessage[]> {
  const recentMoods = (await store.recentMoods(userId, 3)).filter(isEmotion);

  const messages: ChatMessage[] = [
    {
      role: "system",
      content: buildSystemPrompt(nickname, recentMoods, {
        turnCount: Math.floor(history.length / 2) + 1,
        hour: new Date().getHours(),
        memories,
      }),
    },
    ...history.map((h) => ({ role: h.role, content: h.content }) as ChatMessage),
    { role: "user", content: message },
  ];
  return messages;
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
async function prepareTurn(userId: number, nickname: string, body: ChatBody): Promise<PreparedTurn> {
  if (body.mode === "append") {
    return {
      messages: await buildMessages(userId, nickname, body.history, body.message, body.memories),
      userLogId: null,
      staleIds: [],
      content: body.message,
    };
  }

  const lastUser = await store.lastUserLog(userId);
  if (!lastUser) throw Errors.badRequest("还没有可以重新生成的对话");

  const content = body.mode === "edit" ? body.message : lastUser.content;
  const staleIds = await store.logIdsAfter(userId, lastUser.id);

  if (body.mode === "edit") {
    await store.updateLogContent(lastUser.id, content);
  }

  return {
    // 历史必须在删除旧回复之前取：它描述的是"这条提问之前"的上下文
    messages: await buildMessages(
      userId,
      nickname,
      await store.historyBefore(userId, lastUser.id, MAX_HISTORY),
      content,
      body.memories,
    ),
    userLogId: lastUser.id,
    staleIds,
    content,
  };
}

/** 生成成功后落库：清掉被替代的旧回复，再写入新回复（同一原子单元，不会只成一半）。 */
async function commitAssistantLog(
  userId: number,
  turn: PreparedTurn,
  text: string,
  meta: { provider?: string; source?: string },
  mood: { emotion: string; intensity: number },
  care: unknown,
  usage: Usage | null,
): Promise<ChatLogRow> {
  const extra: LogExtra = {
    provider: meta.provider,
    source: meta.source,
    emotion: mood.emotion,
    intensity: mood.intensity,
    care: care ? JSON.stringify(care) : null,
    promptTokens: usage?.promptTokens ?? null,
    completionTokens: usage?.completionTokens ?? null,
  };
  return store.commitTurn(userId, turn, text, extra);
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
chatRoutes.delete("/history", async (c) => {
  const user = c.get("user");
  const cleared = await store.clearLogs(user.id);
  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: { cleared },
  });
});

/** 非流式对话（兼容旧协议 / 简单集成）。 */
chatRoutes.post("/", async (c) => {
  const user = c.get("user");
  chatLimiter.take(`chat:${user.id}`);
  const body = parseBody(await c.req.json().catch(() => null));
  const turn = await prepareTurn(user.id, user.nickname, body);

  const result = await routeAndCall(routeContext(c, body), turn.messages, c.req.raw.signal);
  const { text, mood, care } = parseReply(result.text);

  await commitAssistantLog(user.id, turn, text, result.meta, mood, care, result.usage);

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
  const turn = await prepareTurn(user.id, user.nickname, body);
  const ctx = routeContext(c, body);

  // 先落用户消息（断流也不会丢掉用户说过的话）；记下 id 避免收尾时重复写入
  if (turn.userLogId === null) {
    turn.userLogId = (await store.addLog(user.id, "user", turn.content)).id;
  }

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

      const log = await commitAssistantLog(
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
