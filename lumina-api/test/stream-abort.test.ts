import "./setup.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Hono } from "hono";
import type { Env } from "../src/env.js";
import { sqliteDb as db } from "../src/store/sqlite.js";

let app: Hono<Env>;
let token = "";
let userId = 0;
const deviceId = `abort-device-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

async function register(): Promise<{ token: string; userId: number }> {
  const res = await app.request("/api/v1/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceId, nickname: "中断测试" }),
  });
  const data = (await res.json()) as {
    data: { token: string; userId: number; deviceSecret: string };
  };
  return { token: data.data.token, userId: data.data.userId };
}

async function chat(body: unknown): Promise<Response> {
  return app.request("/api/v1/chat", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

function assistantLogCount(): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM chat_logs WHERE user_id = ? AND role = 'assistant'")
    .get(userId) as { n: number };
  return row.n;
}

/** 挂起的上游：只有客户端中断才会 reject（模拟"请求发出后断开"）。 */
function hangingFetch(): void {
  vi.stubGlobal(
    "fetch",
    ((_url: string | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const fail = () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        };
        if (init?.signal?.aborted) {
          fail();
          return;
        }
        init?.signal?.addEventListener("abort", fail);
      })) as typeof fetch,
  );
}

beforeAll(async () => {
  const { buildApp } = await import("../src/app.js");
  app = buildApp();
  const reg = await register();
  token = reg.token;
  userId = reg.userId;

  // 只有一把自有 Key：一旦降级到 mock，source 就会变
  await app.request("/api/v1/keys", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({
      provider: "custom",
      baseUrl: "https://api.example.com/v1",
      model: "some-model",
      apiKey: `sk-abort-${crypto.randomUUID()}`,
    }),
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("流式降级与客户端中断", () => {
  it("首个候选吐 2 个 chunk 后中断：不降级、不发 done、不落半截助手日志", async () => {
    const before = assistantLogCount();
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      (async () => {
        calls += 1;
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              enc.encode('data: {"choices":[{"delta":{"content":"半句"}}]}\n\n'),
            );
            controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"话"}}]}\n\n'));
            setTimeout(() => controller.error(new Error("upstream aborted")), 10);
          },
        });
        return new Response(stream, { status: 200 });
      }) as typeof fetch,
    );

    try {
      const res = await app.request("/api/v1/chat/stream", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ message: "在吗" }),
      });
      const text = await res.text();

      expect(calls).toBe(1); // 没有换第二个候选
      expect(text).toContain("event: delta");
      expect(text).toContain("UPSTREAM_INTERRUPTED");
      expect(text).not.toContain("event: done");
      expect(text).not.toContain("event: mood");
      expect(assistantLogCount()).toBe(before);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("客户端断开不计入熔断：连续中断 6 次后该 Key 仍可用（未被熔断跳过）", async () => {
    hangingFetch();
    for (let i = 0; i < 6; i++) {
      const ctrl = new AbortController();
      const pending = app.request("/api/v1/chat", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ message: "还醒着吗" }),
        signal: ctrl.signal,
      });
      setTimeout(() => ctrl.abort(), 20);
      await Promise.resolve(pending).catch(() => null);
    }

    vi.stubGlobal(
      "fetch",
      (async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "我在。" } }] }), {
          status: 200,
        })) as typeof fetch,
    );

    const res = await chat({ message: "还在吗" });
    const data = (await res.json()) as {
      success: boolean;
      data: { source: string; text: string };
    };
    expect(data.success).toBe(true);
    // 若中断被错记为失败，熔断会在第 5 次打开并降级成 mock
    expect(data.data.source).toBe("own");
    expect(data.data.text).toBe("我在。");
  });
});
