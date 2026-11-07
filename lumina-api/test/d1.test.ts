import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Hono } from "hono";
import type { Env } from "../src/env.js";
import { openFakeD1 } from "./fake-d1.js";
import { createD1Store } from "../src/store/d1.js";
import { useStore } from "../src/store/index.js";

/**
 * D1 后端的端到端验证：完全走真实路由，只把数据库换成"行为等价于 D1 的假绑定"。
 * 这样同一份路由代码在两种存储上都被证明可用，而不是靠部署时撞运气。
 */
let app: Hono<Env>;
let sqlite: { close(): void };
let dir = "";
let token = "";
let deviceSecret = "";
let userId = 0;

const deviceId = `d1-device-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

function auth(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  };
}

async function logs(): Promise<Array<{ role: string; content: string }>> {
  const res = await app.request("/api/v1/moods/logs", {
    headers: { authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as { data: { logs: Array<{ role: string; content: string }> } };
  return body.data.logs;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "lumina-d1-"));
  const { d1, sqlite: db } = openFakeD1(join(dir, "d1.db"));
  sqlite = db;
  await useStore(createD1Store(d1));

  const { buildApp } = await import("../src/app.js");
  app = buildApp();
});

afterAll(() => {
  sqlite.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // 临时目录清理失败不影响测试结论
  }
});

describe("D1 后端", () => {
  it("注册：设备身份与 token 正常签发", async () => {
    const res = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId, nickname: "边缘访客" }),
    });
    const body = (await res.json()) as {
      success: boolean;
      data: { token: string; userId: number; deviceSecret?: string };
    };
    expect(body.success).toBe(true);
    token = body.data.token;
    userId = body.data.userId;
    deviceSecret = body.data.deviceSecret ?? "";
    expect(token).toBeTruthy();
    expect(deviceSecret.length).toBeGreaterThan(0);
  });

  it("同一 deviceId + 正确 deviceSecret 可再次取回身份（回查写入结果）", async () => {
    const res = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId, deviceSecret }),
    });
    const body = (await res.json()) as { success: boolean; data: { userId: number } };
    expect(body.success).toBe(true);
  });

  it("对话落库：一轮问答在 D1 上写成两条记录", async () => {
    const res = await app.request("/api/v1/chat", auth({ message: "今天有点累", history: [] }));
    const body = (await res.json()) as { success: boolean; data: { text: string } };
    expect(body.success).toBe(true);
    expect(body.data.text.length).toBeGreaterThan(0);

    const rows = await logs();
    expect(rows.map((r) => r.role)).toEqual(["user", "assistant"]);
  });

  it("重新生成：batch 原子地删旧回复 + 写新回复，提问不重复", async () => {
    const res = await app.request("/api/v1/chat", auth({ message: "", mode: "regenerate" }));
    expect(((await res.json()) as { success: boolean }).success).toBe(true);

    const rows = await logs();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.role).toBe("user");
  });

  it("清空存档返回删除条数（D1 的 meta.changes）", async () => {
    const res = await app.request("/api/v1/chat/history", {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    const body = (await res.json()) as { data: { cleared: number } };
    expect(body.data.cleared).toBe(2);
    expect(await logs()).toHaveLength(0);
  });

  it("互助配额单语句原子占位：并发下不会超发", async () => {
    const day = "2026-01-01";
    const results = await Promise.all(
      Array.from({ length: 10 }, () => useDailyQuotaProbe(day)),
    );
    expect(results.filter(Boolean)).toHaveLength(3);
  });
});

/** 直接打 store：把 limit=3 的占位并发打 10 次 */
async function useDailyQuotaProbe(day: string): Promise<boolean> {
  const { store } = await import("../src/store/index.js");
  return store.tryConsumePoolQuota(userId, day, 3);
}
