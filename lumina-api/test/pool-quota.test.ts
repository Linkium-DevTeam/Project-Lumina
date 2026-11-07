import "./setup.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Hono } from "hono";
import type { Env } from "../src/env.js";
import { config } from "../src/config.js";

let app: Hono<Env>;
let recipientToken = "";

const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

async function post(
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await app.request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
}

async function register(deviceId: string): Promise<string> {
  const r = await post("/api/v1/auth/register", { deviceId, nickname: "配额测试" });
  return (r.data.data as { token: string }).token;
}

beforeAll(async () => {
  const { buildApp } = await import("../src/app.js");
  app = buildApp();

  // 捐赠者：一把官方域名的 Key（无自定义 baseUrl，可进池）
  const donorToken = await register(`quota-donor-${stamp}`);
  const created = await post(
    "/api/v1/keys",
    { provider: "deepseek", apiKey: `sk-donor-${crypto.randomUUID()}` },
    donorToken,
  );
  const keyId = (created.data.data as { id: number }).id;
  const donated = await post(`/api/v1/keys/${keyId}/donate`, undefined, donorToken);
  if (donated.status !== 200) throw new Error("捐赠失败，配额用例无法继续");

  // 受助者：没有自有 Key，只开互助模式
  recipientToken = await register(`quota-recipient-${stamp}`);
  await post("/api/v1/auth/aid-mode", { enabled: true }, recipientToken);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("互助池配额原子化", () => {
  it("limit=1：第一次走互助池，第二次被配额挡下并降级到 mock", async () => {
    const original = config.poolDailyLimit;
    config.poolDailyLimit = 1;
    vi.stubGlobal(
      "fetch",
      (async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "我在。" } }] }), {
          status: 200,
        })) as typeof fetch,
    );
    try {
      const first = await post("/api/v1/chat", { message: "第一次" }, recipientToken);
      expect(first.status).toBe(200);
      expect((first.data.data as { source: string }).source).toBe("pool");

      const second = await post("/api/v1/chat", { message: "第二次" }, recipientToken);
      expect(second.status).toBe(200);
      expect((second.data.data as { source: string }).source).toBe("mock");
    } finally {
      config.poolDailyLimit = original;
      vi.unstubAllGlobals();
    }
  });
});
