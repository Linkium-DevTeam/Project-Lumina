import { config } from "./config.js";
import { decryptSecret } from "./crypto.js";
import { store, today } from "./store/index.js";
import type { KeyRow } from "./store/rows.js";
import { BizError, Errors } from "./errors.js";
import { CircuitBreaker } from "./breaker.js";
import { MockProvider } from "./mock.js";
import {
  callChat,
  callChatStream,
  isApiFormat,
  isClientAbort,
  resolveBaseUrl,
  sanitizeUpstreamError,
  type ApiFormat,
  type ChatMessage,
  type StreamEvent,
} from "./provider.js";
import type { RouteSource, Usage } from "./types.js";

const mockProvider = new MockProvider();
const breakers = new Map<string, CircuitBreaker>();

/** 熔断按「Key 维度」隔离：一把坏 Key 不该拖垮同提供商的其它 Key。 */
function breakerFor(key: string): CircuitBreaker {
  let b = breakers.get(key);
  if (!b) {
    b = new CircuitBreaker(key);
    breakers.set(key, b);
  }
  return b;
}

/** 一次候选尝试：来自哪个池、用什么 baseUrl/model/key 调用。 */
export interface Candidate {
  provider: string;
  model: string;
  baseUrl: string;
  /** 惰性解密：只在真正发起调用前才 decryptSecret，坏密文只连坐自己 */
  ciphertext: string;
  format: ApiFormat;
  source: "own" | "pool" | "embed" | "mock";
  keyId: number | null;
  /** 熔断键：provider:keyId（嵌入预设用 presetId，mock 单独一档） */
  breakerKey: string;
}

export interface RouteContext {
  userId: number;
  aidMode: boolean;
  preferredProvider?: string | null;
  /** 嵌入会话绑定的预设：存在时只走该预设的模型配置 */
  embedPresetId?: string | null;
}

export interface RouteMeta {
  provider: string;
  model: string;
  source: RouteSource;
  keyId: number | null;
}

export type RouteEvent =
  | { type: "meta"; meta: RouteMeta }
  | { type: "delta"; text: string }
  | { type: "usage"; usage: Usage };

const mockCandidate = (): Candidate => ({
  provider: "mock",
  model: "lumina-mock",
  baseUrl: "",
  ciphertext: "",
  format: "openai",
  source: "mock",
  keyId: null,
  breakerKey: "mock",
});

/** 按协议构造候选链：自有 Key → 互助池 →（开发）mock；嵌入会话只走预设。 */
export async function buildCandidates(ctx: RouteContext): Promise<Candidate[]> {
  const out: Candidate[] = [];

  // 嵌入会话：唯一候选 = 预设的模型配置（Key 在服务端解密，永不下发）
  if (ctx.embedPresetId) {
    const e = await store.getEmbedLive(ctx.embedPresetId);
    if (e) {
      const isMock = e.provider === "mock";
      try {
        out.push({
          provider: e.provider,
          model: e.model,
          baseUrl: isMock ? "" : resolveBaseUrl(e.provider, e.base_url),
          ciphertext: isMock ? "" : e.ciphertext,
          format: isApiFormat(e.format) ? e.format : "openai",
          source: isMock ? "mock" : "embed",
          keyId: null,
          breakerKey: `${e.provider}:embed:${e.id}`,
        });
      } catch {
        console.warn(`[lumina] 嵌入预设 ${e.id} 的上游地址非法，已跳过`);
      }
      if (config.mock) out.push(mockCandidate());
      return out;
    }
    // 预设已过期/被删除：自动解绑并回退到正常路由，而不是让用户 503
    await store.setUserEmbedPreset(ctx.userId, null);
  }

  for (const k of await store.listKeys(ctx.userId)) {
    if (k.status !== "private") continue;
    if (k.fail_count >= 10) continue;
    if (ctx.preferredProvider && k.provider !== ctx.preferredProvider) continue;
    out.push(toCandidate(k, "own"));
  }

  if (ctx.aidMode) {
    const pool = (await store.listPoolKeys(ctx.preferredProvider ?? undefined)).filter(
      (k) => k.owner_id !== ctx.userId && k.fail_count < 10,
    );
    for (const k of pool) out.push(toCandidate(k, "pool"));
  }

  if (config.mock) out.push(mockCandidate());

  return out;
}

function toCandidate(k: KeyRow, source: "own" | "pool"): Candidate {
  let baseUrl: string;
  try {
    baseUrl = resolveBaseUrl(k.provider, k.base_url);
  } catch {
    baseUrl = ""; // 非法 baseUrl 会在调用前被拦下并跳过该候选
  }
  return {
    provider: k.provider,
    model: k.model,
    baseUrl,
    ciphertext: k.ciphertext,
    format: isApiFormat(k.format) ? k.format : "openai",
    source,
    keyId: k.id,
    breakerKey: `${k.provider}:${k.id}`,
  };
}

/** 尝试前的本地准备：解密 + 池配额占位。失败返回 null（跳过该候选）。 */
async function prepare(
  c: Candidate,
  ctx: RouteContext,
  failures: string[],
): Promise<{ apiKey: string; day: string } | null> {
  let apiKey = "";
  if (c.ciphertext) {
    try {
      apiKey = decryptSecret(c.ciphertext);
    } catch {
      console.warn(`[lumina] 候选 ${c.provider}/${c.keyId} 的密钥密文无法解密，已跳过`);
      failures.push(`${c.provider}:密钥不可用`);
      return null;
    }
  }
  const day = today();
  if (c.source === "pool" && !(await store.tryConsumePoolQuota(ctx.userId, day, config.poolDailyLimit))) {
    failures.push(`${c.provider}:互助配额已用完`);
    return null;
  }
  if (c.source !== "mock" && !c.baseUrl) {
    failures.push(`${c.provider}:上游地址非法`);
    if (c.source === "pool") await store.refundPoolQuota(ctx.userId, day);
    return null;
  }
  return { apiKey, day };
}

/** 记一次失败：熔断 + 池配额退回 + Key 级错误累计。 */
async function noteFailure(
  c: Candidate,
  ctx: RouteContext,
  day: string,
  e: unknown,
  failures: string[],
): Promise<void> {
  breakerFor(c.breakerKey).onFailure();
  if (c.source === "pool") await store.refundPoolQuota(ctx.userId, day);
  if (e instanceof BizError) {
    if (e.authFailure && c.keyId !== null) await store.bumpKeyFail(c.keyId);
    console.warn(`[lumina] 候选 ${c.provider}/${c.model} 失败：${sanitizeUpstreamError(e.message)}`);
    failures.push(`${c.provider}:${e.category ?? "ERROR"}`);
    return;
  }
  const raw = e instanceof Error ? e.message : String(e);
  console.warn(`[lumina] 候选 ${c.provider}/${c.model} 异常：${sanitizeUpstreamError(raw)}`);
  failures.push(`${c.provider}:ERROR`);
}

export interface RouteResult {
  text: string;
  meta: RouteMeta;
  usage: { promptTokens: number; completionTokens: number } | null;
}

/**
 * 非流式路由调用：沿候选链降级，返回第一个成功结果。
 * 成功后按来源记账（Key 使用时间；池配额在尝试前已原子占位）。
 */
export async function routeAndCall(
  ctx: RouteContext,
  messages: ChatMessage[],
  signal?: AbortSignal,
): Promise<RouteResult> {
  const candidates = await buildCandidates(ctx);
  if (candidates.length === 0) throw Errors.providerUnavailable();

  const failures: string[] = [];
  for (const c of candidates) {
    const breaker = breakerFor(c.breakerKey);
    if (!breaker.allow()) {
      failures.push(`${c.provider}:熔断中`);
      continue;
    }
    const ready = await prepare(c, ctx, failures);
    if (!ready) continue;

    try {
      let text: string;
      let usage: { promptTokens: number; completionTokens: number } | null = null;
      if (c.source === "mock") {
        const r = await mockProvider.call(messages);
        text = r.text;
        usage = r.usage;
      } else {
        const r = await callChat({
          baseUrl: c.baseUrl,
          apiKey: ready.apiKey,
          model: c.model,
          format: c.format,
          messages,
          signal,
        });
        text = r.text;
        usage = r.usage;
      }
      breaker.onSuccess();
      await accountSuccess(c);
      return {
        text,
        meta: { provider: c.provider, model: c.model, source: c.source, keyId: c.keyId },
        usage,
      };
    } catch (e) {
      // 客户端断开：不计成败、不降级、不重试，直接把控制权交回上层
      if (isClientAbort(e)) {
        if (c.source === "pool") await store.refundPoolQuota(ctx.userId, ready.day);
        throw e;
      }
      await noteFailure(c, ctx, ready.day, e, failures);
    }
  }
  throw Errors.providerUnavailable(`所有候选提供商均失败（${failures.join("；")}）`);
}

/**
 * 流式路由：先在链上找到第一个能产出增量流的提供商，发出 meta，
 * 之后原样转发 delta。调用方负责结束后的落库。
 *
 * committed：一旦向消费者 yield 过 meta/delta，该候选再出错就只能向上抛，
 * 绝不换下一个候选——否则客户端会收到「A 的半句 + B 的整段」。
 */
export async function* routeAndStream(
  ctx: RouteContext,
  messages: ChatMessage[],
  signal?: AbortSignal,
): AsyncGenerator<RouteEvent> {
  const candidates = await buildCandidates(ctx);
  if (candidates.length === 0) throw Errors.providerUnavailable();

  const failures: string[] = [];
  for (const c of candidates) {
    const breaker = breakerFor(c.breakerKey);
    if (!breaker.allow()) {
      failures.push(`${c.provider}:熔断中`);
      continue;
    }
    const ready = await prepare(c, ctx, failures);
    if (!ready) continue;

    let committed = false;
    try {
      const stream: AsyncGenerator<StreamEvent> =
        c.source === "mock"
          ? mockProvider.stream(messages)
          : callChatStream({
              baseUrl: c.baseUrl,
              apiKey: ready.apiKey,
              model: c.model,
              format: c.format,
              messages,
              signal,
            });

      const first = await stream.next();
      if (first.done) {
        // 首个 chunk 之前就结束：视为失败，仍可降级
        await noteFailure(
          c,
          ctx,
          ready.day,
          new BizError("UPSTREAM_ERROR", "空响应", 502, { category: "EMPTY" }),
          failures,
        );
        continue;
      }

      // 从这里起已经承诺给客户端内容
      committed = true;
      const meta: RouteMeta = {
        provider: c.provider,
        model: c.model,
        source: c.source,
        keyId: c.keyId,
      };
      yield { type: "meta", meta };
      yield first.value;
      for await (const ev of stream) {
        yield ev;
      }

      // 整段流正常结束才记账 / 清零失败计数
      breaker.onSuccess();
      await accountSuccess(c);
      return;
    } catch (e) {
      if (isClientAbort(e)) {
        if (c.source === "pool") await store.refundPoolQuota(ctx.userId, ready.day);
        throw e;
      }
      await noteFailure(c, ctx, ready.day, e, failures);
      if (committed) throw e;
    }
  }
  throw Errors.providerUnavailable(`所有候选提供商均失败（${failures.join("；")}）`);
}

/** 成功调用一把 Key 后记账：池配额已占位，这里只更新轮转时间并清零失败计数。 */
async function accountSuccess(c: Candidate): Promise<void> {
  if (c.keyId === null) return;
  await store.markKeyUsed(c.keyId);
  await store.resetKeyFail(c.keyId);
}
