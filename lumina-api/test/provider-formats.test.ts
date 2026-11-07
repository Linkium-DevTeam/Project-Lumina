import { afterEach, describe, expect, it, vi } from "vitest";
import {
  callChat,
  callChatStream,
  isClientAbort,
  readUsage,
  sanitizeUpstreamError,
  validateUpstreamUrl,
  type CallOptions,
  type StreamEvent,
} from "../src/provider.js";
import type { Usage } from "../src/types.js";
import { BizError } from "../src/errors.js";

/** 测试夹具：运行时生成，非真实凭据。 */
const FAKE_KEY = `sk-test-${crypto.randomUUID().slice(0, 12)}`;
const BEARER = `Bearer ${FAKE_KEY}`;

function baseOpts(overrides: Partial<CallOptions> = {}): CallOptions {
  return {
    baseUrl: "https://api.example.com",
    apiKey: FAKE_KEY,
    model: "some-model",
    format: "openai",
    messages: [
      { role: "system", content: "你是微光。" },
      { role: "user", content: "在吗" },
    ],
    ...overrides,
  };
}

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  redirect?: string;
}

function captureFetch(respondJson: unknown, status = 200): { captured: Captured[] } {
  const captured: Captured[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (
        url: string | URL,
        init?: { headers?: Record<string, string>; body?: string; redirect?: string },
      ) => {
        captured.push({
          url: String(url),
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: JSON.parse(init?.body ?? "{}"),
          redirect: init?.redirect,
        });
        return new Response(JSON.stringify(respondJson), { status });
      },
    ),
  );
  return { captured };
}

function sseFetch(lines: string[]): void {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const l of lines) controller.enqueue(enc.encode(l));
      controller.close();
    },
  });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(stream, { status: 200 })));
}

/** 把流式事件收成「正文 + 用量」，避免每个用例重复写循环。 */
async function collect(gen: AsyncGenerator<StreamEvent>): Promise<{ text: string; usage: Usage | null }> {
  let text = "";
  let usage: Usage | null = null;
  for await (const ev of gen) {
    if (ev.type === "delta") text += ev.text;
    else usage = ev.usage;
  }
  return { text, usage };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("openai 格式", () => {
  it("请求头与端点正确，解析 message.content", async () => {
    const { captured } = captureFetch({
      choices: [{ message: { content: "嗯，我在。" } }],
    });
    const r = await callChat(baseOpts());
    expect(r.text).toBe("嗯，我在。");
    expect(captured[0]!.url).toBe("https://api.example.com/chat/completions");
    expect(captured[0]!.headers.authorization).toBe(BEARER);
    expect(captured[0]!.body.model).toBe("some-model");
    // 不跟随重定向：避免被上游导向内网/中间人
    expect(captured[0]!.redirect).toBe("error");
  });

  it("流式解析 data: 增量，[DONE] 收尾", async () => {
    sseFetch([
      'data: {"choices":[{"delta":{"content":"先呼"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"——吸"}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    const { text } = await collect(callChatStream(baseOpts()));
    expect(text).toBe("先呼——吸");
  });

  it("流式末尾带回 usage，并请求 stream_options.include_usage", async () => {
    const captured: Array<Record<string, unknown>> = [];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const enc = new TextEncoder();
        controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"嗯"}}]}\n\n'));
        controller.enqueue(
          enc.encode('data: {"choices":[],"usage":{"prompt_tokens":45,"completion_tokens":32}}\n\n'),
        );
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: { body?: string }) => {
        captured.push(JSON.parse(init?.body ?? "{}"));
        return new Response(stream, { status: 200 });
      }),
    );

    const { text, usage } = await collect(callChatStream(baseOpts()));
    expect(text).toBe("嗯");
    expect(usage).toEqual({ promptTokens: 45, completionTokens: 32 });
    expect(captured[0]!.stream_options).toEqual({ include_usage: true });
  });

  it("上游不认 stream_options 时去掉该字段重试一次", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: { body?: string }) => {
        bodies.push(JSON.parse(init?.body ?? "{}"));
        call += 1;
        if (call === 1) {
          return new Response(
            JSON.stringify({ error: { message: "Unrecognized request argument: stream_options" } }),
            { status: 400 },
          );
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"好"}}]}\n\n'));
            controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      }),
    );

    const { text } = await collect(callChatStream(baseOpts()));
    expect(text).toBe("好");
    expect(bodies).toHaveLength(2);
    expect(bodies[1]!.stream_options).toBeUndefined();
  });
});

describe("anthropic 格式", () => {
  it("system 提为顶层字段、带 x-api-key 与版本头、端点 /v1/messages", async () => {
    const { captured } = captureFetch({
      content: [{ type: "text", text: "我在。" }],
    });
    const r = await callChat(baseOpts({ format: "anthropic" }));
    expect(r.text).toBe("我在。");
    const req = captured[0]!;
    expect(req.url).toBe("https://api.example.com/v1/messages");
    expect(req.headers["x-api-key"]).toBe(FAKE_KEY);
    expect(req.headers["anthropic-version"]).toBe("2023-06-01");
    expect(req.body.system).toBe("你是微光。");
    const msgs = req.body.messages as Array<{ role: string }>;
    expect(msgs).toHaveLength(1); // system 已抽出
    expect(msgs[0]!.role).toBe("user");
  });

  it("流式解析 content_block_delta", async () => {
    sseFetch([
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"晚"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"安"}}\n\n',
    ]);
    const { text } = await collect(callChatStream(baseOpts({ format: "anthropic" })));
    expect(text).toBe("晚安");
  });

  it("流式用量分两处上报（message_start 的 input + message_delta 的 output）", async () => {
    sseFetch([
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":120,"output_tokens":1}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"嗯"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":48}}\n\n',
    ]);
    const { text, usage } = await collect(callChatStream(baseOpts({ format: "anthropic" })));
    expect(text).toBe("嗯");
    expect(usage).toEqual({ promptTokens: 120, completionTokens: 48 });
  });
});

describe("gemini 格式", () => {
  it("角色映射 model/user、systemInstruction、x-goog-api-key", async () => {
    const { captured } = captureFetch({
      candidates: [{ content: { parts: [{ text: "还没睡？" }] } }],
    });
    const r = await callChat(
      baseOpts({
        format: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "u1" },
          { role: "assistant", content: "a1" },
          { role: "user", content: "u2" },
        ],
      }),
    );
    expect(r.text).toBe("还没睡？");
    const req = captured[0]!;
    expect(req.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/some-model:generateContent",
    );
    expect(req.headers["x-goog-api-key"]).toBe(FAKE_KEY);
    expect((req.body.systemInstruction as { parts: Array<{ text: string }> }).parts[0]!.text).toBe(
      "sys",
    );
    const contents = req.body.contents as Array<{ role: string }>;
    expect(contents.map((c) => c.role)).toEqual(["user", "model", "user"]);
  });

  it("流式走 alt=sse 并解析 candidates parts", async () => {
    sseFetch([
      'data: {"candidates":[{"content":{"parts":[{"text":"早"}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"安"}]}}]}\n\n',
    ]);
    const { text } = await collect(
      callChatStream(
        baseOpts({ format: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta" }),
      ),
    );
    expect(text).toBe("早安");
  });

  it("usageMetadata 换算成 prompt/completion", async () => {
    sseFetch([
      'data: {"candidates":[{"content":{"parts":[{"text":"早"}]}}],"usageMetadata":{"promptTokenCount":12,"candidatesTokenCount":7,"totalTokenCount":19}}\n\n',
    ]);
    const { usage } = await collect(
      callChatStream(
        baseOpts({ format: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta" }),
      ),
    );
    expect(usage).toEqual({ promptTokens: 12, completionTokens: 7 });
  });
});

describe("用量解析", () => {
  it("openai 兼容字段（含 input/output 命名）", () => {
    expect(readUsage("openai", { usage: { prompt_tokens: 10, completion_tokens: 5 } })).toEqual({
      promptTokens: 10,
      completionTokens: 5,
    });
    expect(readUsage("openai", { usage: { input_tokens: 8, output_tokens: 3 } })).toEqual({
      promptTokens: 8,
      completionTokens: 3,
    });
  });

  it("anthropic 把缓存命中算进 prompt", () => {
    expect(
      readUsage("anthropic", {
        usage: { input_tokens: 100, output_tokens: 40, cache_read_input_tokens: 900 },
      }),
    ).toEqual({ promptTokens: 1000, completionTokens: 40 });
  });

  it("gemini 只给 total 时用总数减 prompt 还原 completion", () => {
    expect(
      readUsage("gemini", { usageMetadata: { promptTokenCount: 12, totalTokenCount: 30 } }),
    ).toEqual({ promptTokens: 12, completionTokens: 18 });
  });

  it("上游没报用量时返回 null，而不是伪造 0", () => {
    expect(readUsage("openai", { choices: [] })).toBeNull();
    expect(readUsage("anthropic", { usage: {} })).toBeNull();
    expect(readUsage("gemini", {})).toBeNull();
  });

  it("非流式 callChat 也带出 usage", async () => {
    captureFetch({
      choices: [{ message: { content: "在。" } }],
      usage: { prompt_tokens: 7, completion_tokens: 2 },
    });
    const r = await callChat(baseOpts());
    expect(r.usage).toEqual({ promptTokens: 7, completionTokens: 2 });
  });
});

describe("SSRF 校验", () => {
  it("拒绝非 http(s) 协议", () => {
    expect(() => validateUpstreamUrl("file:///etc/passwd")).toThrow();
    expect(() => validateUpstreamUrl("gopher://x")).toThrow();
  });

  it("拒绝环回/内网/保留地址", () => {
    for (const bad of [
      "http://localhost:11434/v1",
      "http://127.0.0.1:8080/v1",
      "http://192.168.1.5/v1",
      "http://10.0.0.3/v1",
      "http://172.16.0.9/v1",
      "http://169.254.169.254/latest",
      "http://[::1]:9000/v1",
      "http://sub.localhost/v1",
      // IPv6 变体与保留网段
      "http://[::ffff:127.0.0.1]/v1",
      "http://[::ffff:10.0.0.1]/v1",
      "http://[::]/v1",
      "http://0/v1",
      "http://100.64.1.1/v1",
      "http://198.18.0.1/v1",
      "http://[fe80::1]/v1",
      "http://[fd00::1]/v1",
    ]) {
      expect(() => validateUpstreamUrl(bad), bad).toThrow();
    }
  });

  it("放行公网 https 地址并规范化末尾斜杠", () => {
    expect(validateUpstreamUrl("https://api.orcarouter.ai/v1/")).toBe(
      "https://api.orcarouter.ai/v1",
    );
    expect(validateUpstreamUrl("https://[2001:4860:4860::8888]/v1")).toBe(
      "https://[2001:4860:4860::8888]/v1",
    );
  });
});

describe("上游错误脱敏", () => {
  it("抹掉密钥、Bearer 与 URL query，并截断到 200 字符", () => {
    const raw =
      "provider failed: invalid key sk-abcdefgh1234 (Bearer abc.def.ghi) " +
      "POST https://api.example.com/v1/chat?api_key=topsecret&x=1";
    const out = sanitizeUpstreamError(raw);
    expect(out).not.toContain("sk-abcdefgh1234");
    expect(out).not.toContain("abc.def.ghi");
    expect(out).not.toContain("topsecret");
    expect(out).toContain("https://api.example.com/v1/chat");
    expect(sanitizeUpstreamError("x".repeat(500))).toHaveLength(200);
  });
});

describe("客户端中断 vs 上游超时", () => {
  function neverEndingFetch(): void {
    vi.stubGlobal(
      "fetch",
      ((_url: string | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        })) as typeof fetch,
    );
  }

  it("外部 signal abort → ClientAbortError（不计入上游失败）", async () => {
    neverEndingFetch();
    const ctrl = new AbortController();
    const pending = callChat(baseOpts({ signal: ctrl.signal }));
    setTimeout(() => ctrl.abort(), 5);
    const err = await pending.then(
      () => null,
      (e: unknown) => e,
    );
    expect(isClientAbort(err)).toBe(true);
    expect(err instanceof BizError).toBe(false);
  });

  it("内部超时仍映射为上游超时（BizError/TIMEOUT）", async () => {
    neverEndingFetch();
    const err = await callChat(baseOpts({ timeoutMs: 5 })).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err instanceof BizError).toBe(true);
    expect((err as BizError).category).toBe("TIMEOUT");
  });
});
