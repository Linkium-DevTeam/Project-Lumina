import "./setup.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Hono } from "hono";
import type { Env } from "../src/env.js";
import { MockProvider } from "../src/mock.js";
import { sqliteDb as db } from "../src/store/sqlite.js";

let app: Hono<Env>;
let token = "";
let deviceSecret = "";
const deviceId = `test-device-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

const upstreamMock = new MockProvider();

/**
 * 把内置 mock 的话术包成上游 wire 格式。
 * 这样对话用例走的是"自有 Key → 上游"的真实代码路径，但不会真的访问 api.deepseek.com，
 * 断网也能跑。
 */
function stubUpstream(): void {
  vi.stubGlobal(
    "fetch",
    (async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        stream?: boolean;
        messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
      };
      const reply = (await upstreamMock.call(body.messages)).text;
      if (body.stream) {
        const enc = new TextEncoder();
        const chunks = reply.match(/[\s\S]{1,6}/g) ?? [];
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const c of chunks) {
              controller.enqueue(
                enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`),
              );
            }
            // 与真实上游一致：末尾单独一条只带 usage 的 chunk
            controller.enqueue(
              enc.encode('data: {"choices":[],"usage":{"prompt_tokens":45,"completion_tokens":32}}\n\n'),
            );
            controller.enqueue(enc.encode("data: [DONE]\n\n"));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: reply } }],
          usage: { prompt_tokens: 45, completion_tokens: 32 },
        }),
        { status: 200 },
      );
    }) as typeof fetch,
  );
}

async function api(
  method: string,
  path: string,
  body?: unknown,
  withAuth = true,
): Promise<Response> {
  return app.request(path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(withAuth && token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json<T = unknown>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

interface Envelope<T> {
  success: boolean;
  code: string;
  message: string | null;
  data: T;
}

beforeAll(async () => {
  // config 在首次 import 时读取 vitest 注入的环境变量
  const { buildApp } = await import("../src/app.js");
  app = buildApp();
});

beforeEach(async () => {
  stubUpstream();
  // 用例共享同一个用户，限流桶会跨用例累积；每个用例前重置，避免 429 干扰断言
  const { chatLimiter } = await import("../src/routes/chat.js");
  chatLimiter.reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("lumina api", () => {
  it("healthz", async () => {
    const res = await api("GET", "/api/healthz", undefined, false);
    expect(res.status).toBe(200);
  });

  it("注册 → token + 服务端签发的 deviceSecret", async () => {
    const res = await api(
      "POST",
      "/api/v1/auth/register",
      { deviceId, nickname: "测试旅人" },
      false,
    );
    const data = await json<Envelope<{ userId: number; token: string; deviceSecret: string }>>(res);
    expect(data.success).toBe(true);
    expect(data.data.token).toBeTruthy();
    expect(data.data.deviceSecret).toBeTruthy();
    expect(data.data.deviceSecret.length).toBeGreaterThanOrEqual(16);
    token = data.data.token;
    deviceSecret = data.data.deviceSecret;
  });

  it("重复注册：带上正确的 deviceSecret 才重发 token", async () => {
    const res = await api("POST", "/api/v1/auth/register", { deviceId, deviceSecret }, false);
    const data = await json<Envelope<{ token: string | null; userId: number }>>(res);
    expect(data.success).toBe(true);
    expect(data.data.token).toBeTruthy();
  });

  it("知道 deviceId 但没有/错误 deviceSecret 无法接管账号", async () => {
    const missing = await api("POST", "/api/v1/auth/register", { deviceId }, false);
    expect(missing.status).toBe(401);
    const missingBody = await json<Envelope<null>>(missing);
    expect(missingBody.code).toBe("DEVICE_AUTH_FAILED");

    const wrong = await api(
      "POST",
      "/api/v1/auth/register",
      { deviceId, deviceSecret: `wrong-${crypto.randomUUID()}` },
      false,
    );
    expect(wrong.status).toBe(401);
    expect((await json<Envelope<null>>(wrong)).code).toBe("DEVICE_AUTH_FAILED");
  });

  it("无 token 访问被拒", async () => {
    const res = await api("GET", "/api/v1/keys", undefined, false);
    expect(res.status).toBe(401);
  });

  it("添加自有 Key（加密落库，不回传明文）", async () => {
    const res = await api("POST", "/api/v1/keys", {
      provider: "deepseek",
      apiKey: `sk-test-${crypto.randomUUID()}`,
      label: "我的第一个",
    });
    const data = await json<Envelope<{ id: number; status: string }>>(res);
    expect(data.success).toBe(true);
    expect(data.data.status).toBe("private");
    expect(JSON.stringify(data.data)).not.toContain("sk-test-");
  });

  it("自定义 Key 支持 anthropic 格式", async () => {
    const res = await api("POST", "/api/v1/keys", {
      provider: "custom",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-5",
      format: "anthropic",
      apiKey: `sk-ant-${crypto.randomUUID()}`,
    });
    const data = await json<Envelope<{ format: string; provider: string }>>(res);
    expect(data.success).toBe(true);
    expect(data.data.format).toBe("anthropic");
  });

  it("内网上游 baseUrl 被 SSRF 防护拒绝", async () => {
    const res = await api("POST", "/api/v1/keys", {
      provider: "custom",
      baseUrl: "http://169.254.169.254/latest",
      model: "m",
      apiKey: `sk-${crypto.randomUUID()}`,
    });
    expect(res.status).toBe(400);
  });

  it("非法 format 被拒绝", async () => {
    const res = await api("POST", "/api/v1/keys", {
      provider: "custom",
      baseUrl: "https://api.example.com/v1",
      model: "m",
      format: "grpc",
      apiKey: `sk-${crypto.randomUUID()}`,
    });
    expect(res.status).toBe(400);
  });

  it("捐赠 Key 进互助池并查看池状态", async () => {
    const list = await json<Envelope<{ keys: Array<{ id: number }> }>>(
      await api("GET", "/api/v1/keys"),
    );
    const keyId = list.data.keys[0]!.id;

    const donated = await json<Envelope<{ status: string }>>(
      await api("POST", `/api/v1/keys/${keyId}/donate`),
    );
    expect(donated.data.status).toBe("pool");

    const pool = await json<Envelope<{ poolKeys: number; aidMode: boolean; usedToday: number }>>(
      await api("GET", "/api/v1/pool"),
    );
    expect(pool.data.poolKeys).toBeGreaterThanOrEqual(1);
    expect(pool.data.aidMode).toBe(false);
  });

  it("含自定义中转地址的 Key 不能捐入互助池", async () => {
    const list = await json<Envelope<{ keys: Array<{ id: number; provider: string }> }>>(
      await api("GET", "/api/v1/keys"),
    );
    const custom = list.data.keys.find((k) => k.provider === "custom")!;
    const res = await api("POST", `/api/v1/keys/${custom.id}/donate`);
    expect(res.status).toBe(400);
    expect((await json<Envelope<null>>(res)).message).toContain("互助池");
  });

  it("撤回捐赠", async () => {
    const list = await json<Envelope<{ keys: Array<{ id: number; status: string }> }>>(
      await api("GET", "/api/v1/keys"),
    );
    const keyId = list.data.keys[0]!.id;
    const w = await json<Envelope<{ status: string }>>(
      await api("POST", `/api/v1/keys/${keyId}/withdraw`),
    );
    expect(w.data.status).toBe("private");
  });

  it("非流式对话：情绪标签被剥离（上游为 stub，不访问真实网络）", async () => {
    const res = await api("POST", "/api/v1/chat", {
      message: "今天加班到很晚，一个人走回家的路上觉得好孤独，有点撑不住了",
      history: [],
    });
    const data = await json<
      Envelope<{
        text: string;
        mood: { emotion: string };
        source: string;
        provider: string;
        usage: { promptTokens: number; completionTokens: number } | null;
      }>
    >(res);
    expect(data.success).toBe(true);
    expect(data.data.text).not.toContain("[[mood]]");
    expect(data.data.text.length).toBeGreaterThan(4);
    expect(data.data.mood.emotion).toBeTruthy();
    expect(["mock", "own", "pool"]).toContain(data.data.source);
    // 文档承诺的 token 计量：不再恒为 null
    expect(data.data.usage).toEqual({ promptTokens: 45, completionTokens: 32 });
  });

  it("上游 401 会累计 Key 的 fail_count（坏 Key 才会被逐步淘汰）", async () => {
    const list = await json<Envelope<{ keys: Array<{ id: number; failCount?: number }> }>>(
      await api("GET", "/api/v1/keys"),
    );
    const keyId = list.data.keys[0]!.id;

    vi.stubGlobal(
      "fetch",
      (async () =>
        new Response(JSON.stringify({ error: { message: "invalid api key" } }), {
          status: 401,
        })) as typeof fetch,
    );

    const res = await api("POST", "/api/v1/chat", { message: "在吗" });
    const data = await json<Envelope<{ source: string }>>(res);
    expect(data.success).toBe(true); // 降级到 mock，而不是 500
    expect(data.data.source).toBe("mock");

    const row = db.prepare("SELECT fail_count FROM api_keys WHERE id = ?").get(keyId) as {
      fail_count: number;
    };
    expect(row.fail_count).toBeGreaterThanOrEqual(1);
  });

  it("流式对话（SSE）：meta → delta → mood → done", async () => {
    const res = await api("POST", "/api/v1/chat/stream", {
      message: "有点焦虑，明天要做一个很重要的汇报",
    });
    expect(res.status).toBe(200);
    const text = await res.text();

    const events = text
      .split("\n\n")
      .map((block) => block.trim())
      .filter(Boolean)
      .map((block) => {
        const evLine = block.split("\n").find((l) => l.startsWith("event:"));
        const dataLine = block.split("\n").find((l) => l.startsWith("data:"));
        return {
          event: evLine?.slice(6).trim() ?? "",
          data: dataLine?.slice(5).trim() ?? "",
        };
      });

    const kinds = events.map((e) => e.event);
    expect(kinds[0]).toBe("meta");
    expect(kinds).toContain("mood");
    expect(kinds[kinds.length - 1]).toBe("done");
    expect(kinds.filter((k) => k === "delta").length).toBeGreaterThan(2);

    const done = JSON.parse(events.find((e) => e.event === "done")!.data) as {
      text: string;
      care: { level: string } | null;
      usage: { promptTokens: number; completionTokens: number } | null;
    };
    expect(done.text).not.toContain("[[mood]]");
    expect(done.care).toBeNull();
    // 用量随 done 一起下发，并落库（见下一个用例）
    expect(done.usage).toEqual({ promptTokens: 45, completionTokens: 32 });

    const mood = JSON.parse(events.find((e) => e.event === "mood")!.data) as {
      emotion: string;
    };
    expect(mood.emotion).toBe("anxious");
  });

  it("用量落库：存档接口也能读回 token 计量", async () => {
    const logs = await json<
      Envelope<{
        logs: Array<{ role: string; usage: { promptTokens: number; completionTokens: number } | null }>;
      }>
    >(await api("GET", "/api/v1/moods/logs?limit=6"));
    const assistant = logs.data.logs.filter((l) => l.role === "assistant");
    expect(assistant.length).toBeGreaterThan(0);
    const last = assistant[assistant.length - 1]!;
    expect(last.usage).toEqual({ promptTokens: 45, completionTokens: 32 });

    const row = db
      .prepare(
        "SELECT prompt_tokens, completion_tokens FROM chat_logs WHERE role = 'assistant' ORDER BY id DESC LIMIT 1",
      )
      .get() as { prompt_tokens: number | null; completion_tokens: number | null };
    expect(row.prompt_tokens).toBe(45);
    expect(row.completion_tokens).toBe(32);
  });

  it("危机信号：流式回复携带 care 救助卡事件", async () => {
    const res = await api("POST", "/api/v1/chat/stream", {
      message: "我真的不想活了，觉得撑不下去了",
    });
    const text = await res.text();
    const events = text
      .split("\n\n")
      .map((b) => b.trim())
      .filter(Boolean)
      .map((b) => ({
        event: b.split("\n").find((l) => l.startsWith("event:"))?.slice(6).trim() ?? "",
        data: b.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim() ?? "",
      }));

    const careEv = events.find((e) => e.event === "care");
    expect(careEv).toBeTruthy();
    const care = JSON.parse(careEv!.data) as { level: string; text?: string };
    expect(care.level).toBe("urgent");

    const done = JSON.parse(events.find((e) => e.event === "done")!.data) as {
      text: string;
      care: { level: string } | null;
    };
    expect(done.text).not.toContain("[[care]]");
    expect(done.care?.level).toBe("urgent");
    expect(done.text).toContain("12356");
  });

  it("持续低落：gentle 级别救助卡", async () => {
    const res = await api("POST", "/api/v1/chat", {
      message: "我连续失眠好多天了，每天都很丧，觉得活着没意思",
    });
    const data = await json<Envelope<{ care: { level: string } | null; text: string }>>(res);
    expect(data.data.care?.level).toBe("gentle");
    expect(data.data.text).not.toContain("[[care]]");
  });

  it("TTS：没有支持语音的 Key 时给出明确指引", async () => {
    const res = await api("POST", "/api/v1/tts", { text: "晚安" });
    expect(res.status).toBe(400);
    const data = await json<Envelope<null>>(res);
    expect(data.message).toContain("语音");
  });

  it("心情轨迹可查询（非法 limit 不产生 NaN）", async () => {
    const res = await api("GET", "/api/v1/moods?limit=abc");
    const data = await json<Envelope<{ moods: Array<{ emotion: string }> }>>(res);
    expect(data.success).toBe(true);
    expect(data.data.moods.length).toBeGreaterThanOrEqual(2);

    const logs = await json<Envelope<{ logs: unknown[] }>>(
      await api("GET", "/api/v1/moods/logs?limit=NaN"),
    );
    expect(logs.success).toBe(true);
    expect(Array.isArray(logs.data.logs)).toBe(true);
  });

  it("互助模式开关", async () => {
    const on = await json<Envelope<{ enabled: boolean }>>(
      await api("POST", "/api/v1/auth/aid-mode", { enabled: true }),
    );
    expect(on.data.enabled).toBe(true);
    const me = await json<Envelope<{ aidMode: boolean }>>(await api("GET", "/api/v1/me"));
    expect(me.data.aidMode).toBe(true);
  });

  it("message 超长被拒绝", async () => {
    const res = await api("POST", "/api/v1/chat", { message: "x".repeat(4001) });
    expect(res.status).toBe(400);
  });

  it("请求体超过 64KB 直接 413", async () => {
    const res = await app.request("/api/v1/chat", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": "70000",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ message: "x".repeat(70_000) }),
    });
    expect(res.status).toBe(413);
    const body = await json<Envelope<null>>(res);
    expect(body.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("重新生成：替换最后一条回复，不新增提问", async () => {
    const clear = await api("DELETE", "/api/v1/chat/history");
    expect(clear.status).toBe(200);

    await api("POST", "/api/v1/chat", { message: "第一问：今天有点累" });
    const before = await json<Envelope<{ logs: Array<{ role: string; content: string }> }>>(
      await api("GET", "/api/v1/moods/logs?limit=50"),
    );
    expect(before.data.logs.length).toBe(2);

    // regenerate 不需要客户端重发提问：服务端以库里最后一条 user 消息为准
    const res = await api("POST", "/api/v1/chat", { mode: "regenerate" });
    const data = await json<Envelope<{ text: string }>>(res);
    expect(data.success).toBe(true);
    expect(data.data.text.length).toBeGreaterThan(0);

    const after = await json<Envelope<{ logs: Array<{ role: string; content: string }> }>>(
      await api("GET", "/api/v1/moods/logs?limit=50"),
    );
    // 仍然是「一问一答」：旧回复被替换而不是追加
    expect(after.data.logs.length).toBe(2);
    expect(after.data.logs[0]!.role).toBe("user");
    expect(after.data.logs[0]!.content).toBe("第一问：今天有点累");
    expect(after.data.logs[1]!.role).toBe("assistant");
  });

  it("编辑上一条：改写提问文本并替换旧回复", async () => {
    const res = await api("POST", "/api/v1/chat", {
      mode: "edit",
      message: "改写后的提问：其实我今天挺开心的",
    });
    expect(res.status).toBe(200);

    const logs = await json<Envelope<{ logs: Array<{ role: string; content: string }> }>>(
      await api("GET", "/api/v1/moods/logs?limit=50"),
    );
    expect(logs.data.logs.length).toBe(2);
    expect(logs.data.logs[0]!.content).toBe("改写后的提问：其实我今天挺开心的");
  });

  it("没有历史时重新生成返回 400", async () => {
    await api("DELETE", "/api/v1/chat/history");
    const res = await api("POST", "/api/v1/chat", { mode: "regenerate" });
    expect(res.status).toBe(400);
  });

  it("非法 mode 被拒绝", async () => {
    const res = await api("POST", "/api/v1/chat", { message: "hi", mode: "rewind" });
    expect(res.status).toBe(400);
  });

  it("新的开始：清空对话存档后 logs 为空", async () => {
    // 先确保有一条记录，避免依赖前面用例的执行顺序
    await api("POST", "/api/v1/chat", { message: "留一条记录" });
    const before = await json<Envelope<{ logs: unknown[] }>>(
      await api("GET", "/api/v1/moods/logs?limit=50"),
    );
    expect(before.data.logs.length).toBeGreaterThan(0);

    const del = await json<Envelope<{ cleared: number }>>(
      await api("DELETE", "/api/v1/chat/history"),
    );
    expect(del.success).toBe(true);
    expect(del.data.cleared).toBeGreaterThan(0);

    const after = await json<Envelope<{ logs: unknown[] }>>(
      await api("GET", "/api/v1/moods/logs?limit=50"),
    );
    expect(after.data.logs.length).toBe(0);
  });

  it("个人记忆便签：合法 memories 注入系统提示词，非法格式被拒", async () => {
    const badType = await api("POST", "/api/v1/chat", {
      message: "hi",
      memories: "not-an-array",
    });
    expect(badType.status).toBe(400);

    const tooLong = await api("POST", "/api/v1/chat", {
      message: "hi",
      memories: ["a".repeat(101)],
    });
    expect(tooLong.status).toBe(400);

    const { buildSystemPrompt } = await import("../src/persona.js");
    const prompt = buildSystemPrompt("旅人", [], {
      turnCount: 1,
      hour: 23,
      memories: ["养了一只猫", "睡前不想听大道理"],
    });
    expect(prompt).toContain("TA希望你记住的小事");
    expect(prompt).toContain("- 养了一只猫");
    expect(prompt).toContain("- 睡前不想听大道理");
  });
});
