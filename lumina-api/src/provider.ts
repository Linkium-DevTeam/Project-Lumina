import { isIP } from "node:net";
import { config, providerDefault } from "./config.js";
import { BizError, Errors } from "./errors.js";
import type { Usage } from "./types.js";

export type ApiFormat = "openai" | "anthropic" | "gemini";

export const API_FORMATS: readonly ApiFormat[] = ["openai", "anthropic", "gemini"];

export function isApiFormat(v: unknown): v is ApiFormat {
  return typeof v === "string" && (API_FORMATS as readonly string[]).includes(v);
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface CallOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  format: ApiFormat;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

// ── SSRF 防护：上游 URL 白名单校验（创建 Key 与每次调用时都执行）──

/** 客户端主动断开（外部 signal 已 abort）：不是上游的错，不计熔断、不重试。 */
export class ClientAbortError extends Error {
  constructor() {
    super("客户端已断开连接");
    this.name = "ClientAbortError";
  }
}

export function isClientAbort(e: unknown): boolean {
  return (
    e instanceof ClientAbortError ||
    (typeof e === "object" && e !== null && (e as { name?: string }).name === "ClientAbortError")
  );
}

function ipv4Octets(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out as [number, number, number, number];
}

function isPrivateIPv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8、10/8、环回
  if (a === 169 && b === 254) return true; // 链路本地 / 云元数据
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18/15 基准测试
  if (a >= 224) return true; // 组播 / 保留段
  return false;
}

/** 展开 IPv6 为 8 个 16 位分组（支持 :: 压缩与内嵌 IPv4）。 */
function parseIPv6(host: string): number[] | null {
  let s = host.toLowerCase();
  const embedded = s.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (embedded) {
    const o = ipv4Octets(embedded[1]!);
    if (!o) return null;
    const hi = ((o[0] << 8) | o[1]).toString(16);
    const lo = ((o[2] << 8) | o[3]).toString(16);
    s = `${s.slice(0, s.length - embedded[1]!.length)}${hi}:${lo}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 0) return null;
  const groups = halves.length === 1 ? head : [...head, ...new Array<string>(fill).fill("0"), ...tail];
  const nums: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    nums.push(Number.parseInt(g, 16));
  }
  return nums;
}

function isPrivateIPv6(host: string): boolean {
  const g = parseIPv6(host);
  if (!g) return true; // 解析不了按不安全处理
  if (g.every((n) => n === 0)) return true; // [::]
  if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return true; // [::1]
  // IPv4 映射：[::ffff:a.b.c.d]
  if (g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff) {
    return isPrivateIPv4([g[6]! >> 8, g[6]! & 0xff, g[7]! >> 8, g[7]! & 0xff]);
  }
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 唯一本地
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地
  return false;
}

/** hostname 是否为内网 / 环回 / 保留地址（new URL 已把 0、十进制 IP 规范化）。 */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
  const lower = host.toLowerCase();
  if (lower === "localhost" || lower.endsWith(".localhost")) return true;
  if (lower === "0") return true;
  const v4 = ipv4Octets(lower);
  if (v4) return isPrivateIPv4(v4);
  if (isIP(lower) === 6) return isPrivateIPv6(lower);
  return false;
}

export function validateUpstreamUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw Errors.badRequest("baseUrl 不是合法 URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw Errors.badRequest("baseUrl 只允许 http/https 协议");
  }
  if (!config.allowPrivateUpstream && isPrivateHost(url.hostname)) {
    throw Errors.badRequest("baseUrl 指向内网/环回地址（自托管本地模型请设 LUMINA_ALLOW_PRIVATE_UPSTREAM=true）");
  }
  return url.origin + url.pathname.replace(/\/+$/, "");
}

/**
 * 是否指向该提供商的官方域名（未自定义 baseUrl 亦视为官方）。
 * 互助池与匿名预设只接受官方域名，避免受助者的对话被转发到捐赠者的中转服务器。
 */
export function isOfficialBaseUrl(provider: string, baseUrl?: string | null): boolean {
  if (!baseUrl) return true;
  const def = providerDefault(provider);
  if (!def) return false; // custom / 未知提供商一律不算官方
  try {
    return new URL(baseUrl).host.toLowerCase() === new URL(def.baseUrl).host.toLowerCase();
  } catch {
    return false;
  }
}

export function resolveBaseUrl(provider: string, baseUrlOverride?: string | null): string {
  if (baseUrlOverride) return validateUpstreamUrl(baseUrlOverride);
  const def = providerDefault(provider);
  if (!def) throw Errors.badRequest(`未知的提供商：${provider}`);
  return def.baseUrl;
}

// ── 各格式的端点 / 请求体 / 认证头 / 响应解析 ──

function openaiEndpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

function anthropicEndpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/v1/messages`;
}

function geminiEndpoint(baseUrl: string, model: string, stream: boolean): string {
  const b = baseUrl.replace(/\/+$/, "");
  // baseUrl 期望形如 https://generativelanguage.googleapis.com/v1beta
  const action = stream ? "streamGenerateContent?alt=sse" : "generateContent";
  return `${b}/models/${encodeURIComponent(model)}:${action}`;
}

interface WireRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function buildOpenAI(o: CallOptions, stream: boolean, includeUsage: boolean): WireRequest {
  return {
    url: openaiEndpoint(o.baseUrl),
    headers: { "content-type": "application/json", authorization: `Bearer ${o.apiKey}` },
    body: {
      model: o.model,
      messages: o.messages,
      temperature: o.temperature ?? 0.9,
      max_tokens: o.maxTokens ?? 1024,
      stream,
      // OpenAI 默认不在流里回传 usage，需要显式声明；不认这个字段的
      // 兼容实现会在 400 里报错，届时去掉重试一次（见 callChatStream）。
      ...(stream && includeUsage ? { stream_options: { include_usage: true } } : {}),
    },
  };
}

function buildAnthropic(o: CallOptions, stream: boolean): WireRequest {
  const system = o.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  return {
    url: anthropicEndpoint(o.baseUrl),
    headers: {
      "content-type": "application/json",
      "x-api-key": o.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: {
      model: o.model,
      ...(system ? { system } : {}),
      messages: o.messages
        .filter((m) => m.role !== "system")
        .map((m) => ({ role: m.role, content: m.content })),
      max_tokens: o.maxTokens ?? 1024,
      temperature: o.temperature ?? 0.9,
      ...(stream ? { stream: true } : {}),
    },
  };
}

function buildGemini(o: CallOptions, stream: boolean): WireRequest {
  const system = o.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  return {
    url: geminiEndpoint(o.baseUrl, o.model, stream),
    headers: { "content-type": "application/json", "x-goog-api-key": o.apiKey },
    body: {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: o.messages
        .filter((m) => m.role !== "system")
        .map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        })),
      generationConfig: {
        temperature: o.temperature ?? 0.9,
        maxOutputTokens: o.maxTokens ?? 1024,
      },
    },
  };
}

function buildRequest(o: CallOptions, stream: boolean, includeUsage = true): WireRequest {
  switch (o.format) {
    case "anthropic":
      return buildAnthropic(o, stream);
    case "gemini":
      return buildGemini(o, stream);
    default:
      return buildOpenAI(o, stream, includeUsage);
  }
}

// ── 用量解析 ──
//
// 三家协议的字段名各不相同，且流式与阻塞式的结构也有差异：
//   openai     : usage.prompt_tokens / completion_tokens
//   anthropic  : usage.input_tokens / output_tokens（流式还分 message_start / message_delta 两处，
//                并额外给出 cache_read / cache_creation 两个缓存计费项）
//   gemini     : usageMetadata.promptTokenCount / candidatesTokenCount
// 任何一个字段缺失都当作「上游没报」，返回 null 而不是 0——0 会让前端误以为真的免费。

function nonNegative(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
}

function pick(a: unknown, b: unknown, c?: unknown): number | null {
  const first = nonNegative(a);
  if (first !== null) return first;
  const second = nonNegative(b);
  if (second !== null) return second;
  return nonNegative(c);
}

export function readUsage(format: ApiFormat, json: unknown): Usage | null {
  const j = json as {
    usage?: Record<string, unknown> | null;
    message?: { usage?: Record<string, unknown> | null };
    usageMetadata?: Record<string, unknown> | null;
  };

  if (format === "anthropic") {
    // message_start 把 usage 挂在 message 下，message_delta 挂在顶层
    const u = j.usage ?? j.message?.usage;
    if (!u) return null;
    const input = nonNegative(u.input_tokens);
    const output = nonNegative(u.output_tokens);
    if (input === null && output === null) return null;
    // 缓存命中的 input 单独计费，一起算进 prompt 总量更接近账单
    const cached = (nonNegative(u.cache_read_input_tokens) ?? 0) + (nonNegative(u.cache_creation_input_tokens) ?? 0);
    return { promptTokens: (input ?? 0) + cached, completionTokens: output ?? 0 };
  }

  if (format === "gemini") {
    const u = j.usageMetadata;
    if (!u) return null;
    const prompt = pick(u.promptTokenCount, u.prompt_token_count);
    const candidates = pick(u.candidatesTokenCount, u.candidates_token_count);
    const total = pick(u.totalTokenCount, u.total_token_count);
    if (prompt === null && candidates === null && total === null) return null;
    // 老版本只给 totalTokenCount：用总数减 prompt 还原 completion
    const completion = candidates ?? Math.max(0, (total ?? 0) - (prompt ?? 0));
    return { promptTokens: prompt ?? 0, completionTokens: completion };
  }

  const u = j.usage;
  if (!u) return null;
  // 部分 OpenAI 兼容实现用 input/output 命名（新版官方文档也接受）
  const prompt = pick(u.prompt_tokens, u.input_tokens);
  const completion = pick(u.completion_tokens, u.output_tokens);
  if (prompt === null && completion === null) return null;
  return { promptTokens: prompt ?? 0, completionTokens: completion ?? 0 };
}

/** 流式输出：正文增量与用量各走一条，用量通常只在末尾出现一次。 */
export type StreamEvent = { type: "delta"; text: string } | { type: "usage"; usage: Usage };

/** 合并多次上报的用量（流式分片各自只带一部分）。 */
function mergeUsage(prev: Usage | null, next: Usage): Usage {
  return {
    promptTokens: Math.max(prev?.promptTokens ?? 0, next.promptTokens),
    completionTokens: Math.max(prev?.completionTokens ?? 0, next.completionTokens),
  };
}

function openaiDelta(json: unknown): string {
  const j = json as { choices?: Array<{ delta?: { content?: string } }> };
  return j.choices?.[0]?.delta?.content ?? "";
}

function openaiText(json: unknown): string {
  const j = json as { choices?: Array<{ message?: { content?: string } }> };
  return j.choices?.[0]?.message?.content ?? "";
}

function anthropicDelta(json: unknown): string {
  const j = json as { type?: string; delta?: { type?: string; text?: string } };
  return j.type === "content_block_delta" && j.delta?.type === "text_delta"
    ? (j.delta.text ?? "")
    : "";
}

function anthropicText(json: unknown): string {
  const j = json as { content?: Array<{ type?: string; text?: string }> };
  return (j.content ?? [])
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("");
}

function geminiDelta(json: unknown): string {
  const j = json as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  return (j.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("");
}

const geminiText = geminiDelta;

function deltaOf(format: ApiFormat, json: unknown): string {
  switch (format) {
    case "anthropic":
      return anthropicDelta(json);
    case "gemini":
      return geminiDelta(json);
    default:
      return openaiDelta(json);
  }
}

function textOf(format: ApiFormat, json: unknown): string {
  switch (format) {
    case "anthropic":
      return anthropicText(json);
    case "gemini":
      return geminiText(json);
    default:
      return openaiText(json);
  }
}

async function readError(format: ApiFormat, res: Response): Promise<string> {
  try {
    const body = (await res.json()) as Record<string, unknown>;
    if (format === "anthropic" && typeof body.error === "object" && body.error) {
      const e = body.error as { message?: string };
      if (e.message) return e.message;
    }
    if (format === "gemini" && typeof body.error === "object" && body.error) {
      const e = body.error as { message?: string };
      if (e.message) return e.message;
    }
    const generic = body as {
      error?: { message?: string } | string;
      message?: string;
      msg?: string;
    };
    if (typeof generic.error === "object" && generic.error?.message) return generic.error.message;
    if (typeof generic.error === "string") return generic.error;
    return generic.message ?? generic.msg ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

/** 上游错误脱敏：抹掉密钥、Bearer 头与 URL query，再截断到 200 字符。 */
export function sanitizeUpstreamError(msg: string): string {
  return msg
    .replace(/(Bearer)\s+\S+/gi, "$1 ***")
    .replace(/sk-[A-Za-z0-9_-]{4,}/g, "sk-***")
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, "$1?<redacted>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/** 上游明确表示「这把 Key 不可用」（401/402/403 或 invalid api key 文案）。 */
function looksLikeAuthError(status: number, msg: string): boolean {
  if (status === 401 || status === 402 || status === 403) return true;
  return /invalid[\s_-]*api[\s_-]*key|incorrect[\s_-]*api[\s_-]*key|api[\s_-]*key[\s_-]*(?:invalid|not[\s_-]*valid)|unauthori[sz]ed|authentication/i.test(
    msg,
  );
}

function upstreamFailure(status: number, rawMessage: string): BizError {
  return Errors.upstream(sanitizeUpstreamError(rawMessage), {
    authFailure: looksLikeAuthError(status, rawMessage),
    category: `HTTP ${status}`,
  });
}

const REDIRECT_ERROR = "上游返回重定向（已拒绝跟随）";

/** 非流式调用（按 format 适配）。失败抛 BizError，由路由层决定降级。 */
export async function callChat(
  opts: CallOptions,
): Promise<{ text: string; usage: Usage | null }> {
  const wire = buildRequest(opts, false);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(wire.url, {
      method: "POST",
      headers: wire.headers,
      body: JSON.stringify(wire.body),
      signal: controller.signal,
      // 不跟随重定向：上游把请求导向别处（可能是内网/中间人）一律视为失败
      redirect: "error",
    });
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
      throw Errors.upstream(REDIRECT_ERROR, { category: "REDIRECT" });
    }
    if (!res.ok) throw upstreamFailure(res.status, await readError(opts.format, res));
    const json = await res.json();
    return { text: textOf(opts.format, json), usage: readUsage(opts.format, json) };
  } catch (e) {
    if (isClientAbort(e)) throw e;
    if (opts.signal?.aborted === true) throw new ClientAbortError();
    if (e instanceof Error && e.name === "AbortError") {
      throw Errors.upstream("上游响应超时", { category: "TIMEOUT" });
    }
    if (e instanceof BizError) throw e;
    throw Errors.upstream(sanitizeUpstreamError(e instanceof Error ? e.message : String(e)), {
      category: "NETWORK",
    });
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

const USAGE_UNSUPPORTED_RE = /stream_options|include_usage|unknown\s*(?:field|parameter|argument)/i;

/**
 * 流式调用：正文增量与用量都从同一条 SSE 里解析出来。
 * 各协议的差异（OpenAI 的 choices[].delta、Anthropic 的 content_block_delta、
 * Gemini 的 candidates[].parts、以及各自的 usage 结构）在解析器内消化。
 */
export async function* callChatStream(opts: CallOptions): AsyncGenerator<StreamEvent> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 120_000);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  const post = (includeUsage: boolean): Promise<Response> => {
    const wire = buildRequest(opts, true, includeUsage);
    return fetch(wire.url, {
      method: "POST",
      headers: wire.headers,
      body: JSON.stringify(wire.body),
      signal: controller.signal,
      redirect: "error",
    });
  };

  try {
    let res = await post(true);
    // 兼容实现可能不认 stream_options：只在 400 且明确提示该字段时才去掉重试一次
    if (!res.ok && res.status === 400 && opts.format === "openai") {
      const msg = await readError(opts.format, res);
      if (!USAGE_UNSUPPORTED_RE.test(msg)) throw upstreamFailure(400, msg);
      res = await post(false);
    }
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
      throw Errors.upstream(REDIRECT_ERROR, { category: "REDIRECT" });
    }
    if (!res.ok || !res.body) throw upstreamFailure(res.status, await readError(opts.format, res));

    reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    // 流式用量分散在多条事件里（Anthropic 分 message_start/message_delta，
    // Gemini 每个 chunk 都带一份累计值），逐条取最大值合并，最后统一上报。
    let usage: Usage | null = null;

    readLoop: for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") break readLoop;
        try {
          const json = JSON.parse(payload);
          const u = readUsage(opts.format, json);
          if (u) usage = mergeUsage(usage, u);
          const delta = deltaOf(opts.format, json);
          if (delta) yield { type: "delta", text: delta };
        } catch {
          // 忽略无法解析的心跳/杂项行
        }
      }
    }
    if (usage) yield { type: "usage", usage };
  } catch (e) {
    if (isClientAbort(e)) throw e;
    if (opts.signal?.aborted === true) throw new ClientAbortError();
    if (e instanceof Error && e.name === "AbortError") {
      throw Errors.upstream("上游响应超时", { category: "TIMEOUT" });
    }
    if (e instanceof BizError) throw e;
    throw Errors.upstream(sanitizeUpstreamError(e instanceof Error ? e.message : String(e)), {
      category: "NETWORK",
    });
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
    // 异常/提前返回时释放上游连接，避免占着 socket 与配额
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // reader 已关闭
      }
    }
  }
}
