import "./setup.js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Hono } from "hono";
import type { Env } from "../src/env.js";
import { sqliteDb as db } from "../src/store/sqlite.js";

let app: Hono<Env>;
const ADMIN = { authorization: "Bearer test-admin-token" };
const deviceId = `embed-visitor-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

async function api(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return app.request(path, {
    method,
    headers: { "content-type": "application/json", ...headers },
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

let presetId = "";
let visitorToken = "";
let visitorSecret = "";
const tempIds: Array<{ id: string; manageToken: string }> = [];

beforeAll(async () => {
  const { buildApp } = await import("../src/app.js");
  app = buildApp();
});

describe("嵌入预设", () => {
  it("管理接口需要 admin token", async () => {
    const res = await api("POST", "/api/v1/embeds", { provider: "mock" });
    expect(res.status).toBe(401);
    const res2 = await api("POST", "/api/v1/embeds", { provider: "mock" }, {
      authorization: "Bearer wrong-token",
    });
    expect(res2.status).toBe(401);
  });

  it("创建预设（mock 提供商，演示场景）", async () => {
    const res = await api(
      "POST",
      "/api/v1/embeds",
      {
        provider: "mock",
        label: "示例站点",
        greeting: "晚上好，我是这个网站的倾听伙伴。",
      },
      ADMIN,
    );
    const data = await json<Envelope<{ id: string; providerLabel: string }>>(res);
    expect(data.success).toBe(true);
    expect(data.data.id).toMatch(/^emb_/);
    expect(data.data.providerLabel).toBeTruthy();
    presetId = data.data.id;
  });

  it("公开 config 不含任何密钥字段", async () => {
    const res = await api("GET", `/api/v1/embeds/${presetId}/config`);
    expect(res.status).toBe(200);
    const data = await json<Envelope<Record<string, unknown>>>(res);
    expect(data.data.model).toBe("lumina-mock");
    expect(data.data.greeting).toContain("倾听伙伴");
    expect(JSON.stringify(data.data)).not.toContain("ciphertext");
    expect(JSON.stringify(data.data)).not.toContain("apiKey");
  });

  it("访客会话：匿名注册并绑定预设，服务端签发 deviceSecret", async () => {
    const res = await api("POST", `/api/v1/embeds/${presetId}/session`, { deviceId });
    const data = await json<
      Envelope<{ token: string; user: { id: number }; greeting: string; deviceSecret: string }>
    >(res);
    expect(data.success).toBe(true);
    expect(data.data.token).toBeTruthy();
    expect(data.data.greeting).toContain("倾听伙伴");
    expect(data.data.deviceSecret).toBeTruthy();
    visitorToken = data.data.token;
    visitorSecret = data.data.deviceSecret;

    // 会话身份可用
    const me = await json<Envelope<{ user: { nickname: string } }>>(
      await app.request("/api/v1/me", {
        headers: { authorization: `Bearer ${visitorToken}` },
      }),
    );
    expect(me.data.user.nickname).toBe("示例站点");
  });

  it("同一 deviceId 不带 deviceSecret 建会话 → 401（不能接管访客身份）", async () => {
    const missing = await api("POST", `/api/v1/embeds/${presetId}/session`, { deviceId });
    expect(missing.status).toBe(401);
    expect((await json<Envelope<null>>(missing)).code).toBe("DEVICE_AUTH_FAILED");

    const wrong = await api("POST", `/api/v1/embeds/${presetId}/session`, {
      deviceId,
      deviceSecret: `wrong-${crypto.randomUUID()}`,
    });
    expect(wrong.status).toBe(401);
  });

  it("本人凭证确认后可切换绑定，并可通过 leave-embed 解绑", async () => {
    const created = await json<Envelope<{ id: string }>>(
      await api("POST", "/api/v1/embeds", { provider: "mock", label: "另一个站点" }, ADMIN),
    );
    const sess = await api("POST", `/api/v1/embeds/${created.data.id}/session`, {
      deviceId,
      deviceSecret: visitorSecret,
    });
    expect(sess.status).toBe(200);

    const me = await json<Envelope<{ user: { id: number } }>>(
      await app.request("/api/v1/me", {
        headers: { authorization: `Bearer ${visitorToken}` },
      }),
    );
    const userId = me.data.user.id;
    expect(
      (db.prepare("SELECT embed_preset_id FROM users WHERE id = ?").get(userId) as {
        embed_preset_id: string | null;
      }).embed_preset_id,
    ).toBe(created.data.id);

    const left = await json<Envelope<{ ok: boolean }>>(
      await app.request("/api/v1/auth/leave-embed", {
        method: "POST",
        headers: { authorization: `Bearer ${visitorToken}` },
      }),
    );
    expect(left.data.ok).toBe(true);
    expect(
      (db.prepare("SELECT embed_preset_id FROM users WHERE id = ?").get(userId) as {
        embed_preset_id: string | null;
      }).embed_preset_id,
    ).toBeNull();

    // 复原绑定，供后续「嵌入会话对话走预设」用例使用
    await api("POST", `/api/v1/embeds/${presetId}/session`, { deviceId, deviceSecret: visitorSecret });
  });

  it("嵌入会话对话走预设：mock 预设标记为演示来源", async () => {
    const res = await app.request("/api/v1/chat", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${visitorToken}`,
      },
      body: JSON.stringify({ message: "今天有点累，想找人说说话" }),
    });
    const data = await json<
      Envelope<{ text: string; source: string; mood: { emotion: string } }>
    >(res);
    expect(data.success).toBe(true);
    expect(data.data.source).toBe("mock"); // mock 预设即演示提供商
    expect(data.data.text).not.toContain("[[mood]]");
  });

  it("真实提供商预设：source=embed，Key 仅在服务端解密并直连上游", async () => {
    let capturedAuth = "";
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      (async (url: string | URL, init?: { headers?: Record<string, string> }) => {
        capturedAuth = (init?.headers?.authorization ?? "") as string;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "嗯，我在。" } }] }),
          { status: 200 },
        );
      }) as typeof fetch,
    );
    try {
      const created = await json<Envelope<{ id: string }>>(
        await api(
          "POST",
          "/api/v1/embeds",
          {
            provider: "custom",
            baseUrl: "https://api.example.com/v1",
            model: "some-model",
            apiKey: `sk-embed-${crypto.randomUUID()}`,
          },
          ADMIN,
        ),
      );
      const sess = await json<Envelope<{ token: string }>>(
        await api("POST", `/api/v1/embeds/${created.data.id}/session`, {
          deviceId: `embed-real-${Date.now()}`,
        }),
      );
      const chat = await app.request("/api/v1/chat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${sess.data.token}`,
        },
        body: JSON.stringify({ message: "在吗" }),
      });
      const data = await json<Envelope<{ source: string; text: string }>>(chat);
      expect(data.success).toBe(true);
      expect(data.data.source).toBe("embed");
      expect(data.data.text).toBe("嗯，我在。");
      // 预设密钥由服务端解密后直连上游，全程未出现在任何响应里
      expect(capturedAuth).toMatch(/^Bearer sk-embed-/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("预设过期后自动解绑并回退正常路由（不 503）", async () => {
    const created = await json<Envelope<{ id: string }>>(
      await api("POST", "/api/v1/embeds", { provider: "mock", label: "会失效的站点" }, ADMIN),
    );
    const dev = `expiring-${Date.now()}`;
    const sess = await json<Envelope<{ token: string }>>(
      await api("POST", `/api/v1/embeds/${created.data.id}/session`, { deviceId: dev }),
    );
    // 直接让预设过期（惰性淘汰）
    db.prepare("UPDATE embeds SET expires_at = '2000-01-01T00:00:00Z' WHERE id = ?").run(
      created.data.id,
    );

    const chat = await app.request("/api/v1/chat", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${sess.data.token}`,
      },
      body: JSON.stringify({ message: "还在吗" }),
    });
    const data = await json<Envelope<{ source: string }>>(chat);
    expect(data.success).toBe(true);
    expect(data.data.source).toBe("mock");

    const row = db.prepare("SELECT embed_preset_id FROM users WHERE device_id = ?").get(dev) as {
      embed_preset_id: string | null;
    };
    expect(row.embed_preset_id).toBeNull();
  });

  it("预设不可跨用途删除：删除后对话降级失败", async () => {
    const res = await api("POST", "/api/v1/embeds", { provider: "mock" }, ADMIN);
    const created = await json<Envelope<{ id: string }>>(res);
    const del = await api("DELETE", `/api/v1/embeds/${created.data.id}`, undefined, ADMIN);
    expect(del.status).toBe(200);

    // 用一个已删除预设建会话 → 404
    const res2 = await api("POST", `/api/v1/embeds/${created.data.id}/session`, {
      deviceId: `gone-${Date.now()}`,
    });
    expect(res2.status).toBe(404);
  });

  it("列表返回全部预设（无密钥字段）", async () => {
    const res = await api("GET", "/api/v1/embeds", undefined, ADMIN);
    const data = await json<Envelope<{ embeds: Array<{ id: string }> }>>(res);
    expect(data.data.embeds.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(data.data)).not.toContain("ciphertext");
  });

  it("内网上游 baseUrl 被 SSRF 防护拒绝", async () => {
    const res = await api(
      "POST",
      "/api/v1/embeds",
      { provider: "custom", baseUrl: "http://192.168.1.4/v1", model: "m", apiKey: `sk-${crypto.randomUUID()}` },
      ADMIN,
    );
    expect(res.status).toBe(400);
  });
});

describe("匿名临时预设", () => {
  beforeAll(() => {
    // 清掉此前运行遗留的临时预设，保证上限用例的算数成立
    db.prepare("DELETE FROM embeds WHERE expires_at IS NOT NULL").run();
  });

  it("无鉴权创建：返回 id + 一次性 manageToken + 过期时间", async () => {
    const res = await api("POST", "/api/v1/embeds/temp", {
      provider: "mock",
      label: "临时站点",
      greeting: "临时陪你一会儿。",
    });
    expect(res.status).toBe(200);
    const data = await json<
      Envelope<{ id: string; manageToken: string; expiresAt: string; ttlHours: number }>
    >(res);
    expect(data.data.id).toMatch(/^emb_/);
    expect(data.data.manageToken).toBeTruthy();
    expect(data.data.ttlHours).toBeGreaterThan(0);
    tempIds.push({ id: data.data.id, manageToken: data.data.manageToken });
  });

  it("匿名临时预设拒绝自定义中转地址（防止把访客对话导向创建者的服务器）", async () => {
    const res = await api("POST", "/api/v1/embeds/temp", {
      provider: "custom",
      baseUrl: "https://relay.example.net/v1",
      model: "m",
      apiKey: `sk-${crypto.randomUUID()}`,
    });
    expect(res.status).toBe(400);
    expect((await json<Envelope<null>>(res)).message).toContain("官方域名");
  });

  it("临时预设可正常建会话与对话", async () => {
    const first = tempIds[0]!;
    const sess = await json<Envelope<{ token: string }>>(
      await api("POST", `/api/v1/embeds/${first.id}/session`, { deviceId: `temp-${Date.now()}` }),
    );
    expect(sess.success).toBe(true);
    const chat = await app.request("/api/v1/chat", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${sess.data.token}`,
      },
      body: JSON.stringify({ message: "在吗" }),
    });
    const data = await json<Envelope<{ source: string }>>(chat);
    expect(data.data.source).toBe("mock");
  });

  it("manageToken 可以删除自己创建的预设；别人的不行", async () => {
    const first = tempIds[0]!;
    // 别的 token 删不了
    const wrong = await api("DELETE", `/api/v1/embeds/${first.id}`, undefined, {
      "x-embed-token": `wrong-${crypto.randomUUID()}`,
    });
    expect(wrong.status).toBe(401);
    // 自己的 token 可以
    const ok = await api("DELETE", `/api/v1/embeds/${first.id}`, undefined, {
      "x-embed-token": first.manageToken,
    });
    expect(ok.status).toBe(200);
    const gone = await json<Envelope<null>>(await api("GET", `/api/v1/embeds/${first.id}/config`));
    expect(gone.success).toBe(false);
  });

  it("过期的临时预设视为不存在（惰性淘汰）", async () => {
    const res = await api("POST", "/api/v1/embeds/temp", { provider: "mock" });
    const created = await json<Envelope<{ id: string }>>(res);
    // 直接把过期时间改到过去（模拟 TTL 流逝）
    db.prepare("UPDATE embeds SET expires_at = '2000-01-01T00:00:00Z' WHERE id = ?").run(
      created.data.id,
    );
    const cfg = await api("GET", `/api/v1/embeds/${created.data.id}/config`);
    expect(cfg.status).toBe(404);
    const sess = await api("POST", `/api/v1/embeds/${created.data.id}/session`, {
      deviceId: `expired-${Date.now()}`,
    });
    expect(sess.status).toBe(404);
  });

  it("在场上限内可继续创建，超限被拒", async () => {
    // 上限 3（LUMINA_EMBED_TEMP_LIMIT=3）：当前 live temp = 0，建满 3 个后第 4 个被拒
    const ids: Array<{ id: string; manageToken: string }> = [];
    for (let i = 0; i < 3; i++) {
      const res = await api("POST", "/api/v1/embeds/temp", { provider: "mock" });
      expect(res.status).toBe(200);
      const data = await json<Envelope<{ id: string; manageToken: string }>>(res);
      ids.push(data.data);
    }
    const overflow = await api("POST", "/api/v1/embeds/temp", { provider: "mock" });
    expect(overflow.status).toBe(429);

    // 清理，给其他用例留出余量
    for (const it of ids) {
      await api("DELETE", `/api/v1/embeds/${it.id}`, undefined, {
        "x-embed-token": it.manageToken,
      });
    }
  });
});
