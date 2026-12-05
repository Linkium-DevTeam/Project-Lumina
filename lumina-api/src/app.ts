import { Hono } from "hono";
import { cors } from "hono/cors";
import { config } from "./config.js";
import { BizError } from "./errors.js";
import { isClientAbort } from "./provider.js";
import { RateLimiter } from "./ratelimit.js";
import { authRoutes, requireAuth } from "./routes/auth.js";
import { keyRoutes } from "./routes/keys.js";
import { poolRoutes } from "./routes/pool.js";
import { chatRoutes } from "./routes/chat.js";
import { moodRoutes } from "./routes/moods.js";
import { ttsRoutes } from "./routes/tts.js";
import { embedRoutes } from "./routes/embed.js";
import type { Env } from "./env.js";

/** @hono/node-server 在 c.env.incoming 挂原始 IncomingMessage（未在类型里声明）。 */
interface NodeEnv {
  incoming?: { socket?: { remoteAddress?: string } };
}

/** API 请求体上限（对话正文 + 历史足够，挡掉大体积垃圾请求）。 */
const MAX_BODY_BYTES = 65536;

const SECURITY_HEADERS: Record<string, string> = {
  // 注意：embed.html 需要被第三方站点 iframe 嵌入，故不设 X-Frame-Options 或 frame-ancestors
  "Content-Security-Policy":
    // img-src 允许 data:——favicon 与内联 SVG 图标走的是 data URI
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
};

/** 组装 Hono 应用（与监听端口解耦，便于测试与复用）。 */
export function buildApp(): Hono<Env> {
  const app = new Hono<Env>();

  if (config.corsOrigin) {
    app.use("/api/*", cors({ origin: config.corsOrigin }));
  }

  // 安全响应头：只加在页面/静态资源上（API 响应保持纯 JSON）
  app.use("*", async (c, next) => {
    await next();
    if (c.req.path.startsWith("/api/")) return;
    const headers = new Headers(c.res.headers);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
    c.res = new Response(c.res.body, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers,
    });
  });

  // 请求体上限：content-length 超限直接 413，不读正文
  app.use("/api/*", async (c, next) => {
    const raw = c.req.header("content-length");
    if (raw !== undefined) {
      const len = Number(raw);
      if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
        return c.json(
          { success: false, code: "PAYLOAD_TOO_LARGE", message: "请求体过大", data: null },
          413,
        );
      }
    }
    await next();
  });

  // 全局限流：粗粒度防滥用（细粒度在 chat 路由内）
  const globalLimiter = new RateLimiter(240, 120);
  app.use("/api/*", async (c, next) => {
    globalLimiter.take(`ip:${clientIp(c)}`);
    await next();
  });

  app.onError((err, c) => {
    // 客户端已断开：返回空响应（实际不会送达），也不必刷错误日志
    if (isClientAbort(err)) return c.body(null, 204);
    if (err instanceof BizError) {
      return c.json(
        { success: false, code: err.code, message: err.message, data: null },
        err.status as 400,
      );
    }
    console.error("[lumina] unhandled:", err);
    return c.json(
      { success: false, code: "INTERNAL", message: "服务开小差了，稍后再试", data: null },
      500,
    );
  });

  app.get("/api/healthz", (c) => c.json({ status: "ok", service: "lumina", version: "2.0.0" }));

  app.route("/api/v1/auth", authRoutes);
  app.route("/api/v1/keys", keyRoutes);
  app.route("/api/v1/pool", poolRoutes);
  app.route("/api/v1/chat", chatRoutes);
  app.route("/api/v1/moods", moodRoutes);
  app.route("/api/v1/tts", ttsRoutes);
  app.route("/api/v1/embeds", embedRoutes);

  // 聚合入口：身份 + 互助模式
  app.get("/api/v1/me", requireAuth(), (c) => {
    const user = c.get("user");
    return c.json({
      success: true,
      code: "OK",
      message: null,
      data: {
        user: { id: user.id, nickname: user.nickname, createdAt: user.created_at },
        aidMode: user.aid_mode === 1,
      },
    });
  });

  return app;
}

/**
 * 客户端地址：
 * - 仅当显式信任反向代理（LUMINA_TRUST_PROXY）时才读 x-forwarded-for，且取最后一段
 *   （最后一段由最近的代理写入，无法被客户端伪造）。
 * - Node/容器：用 TCP 对端地址，避免"XFF 随便填 = 限流形同虚设"。
 * - Workers：没有 socket，退回 cf-connecting-ip（由 Cloudflare 边缘写入，客户端改不了）。
 */
function clientIp(c: import("hono").Context<Env>): string {
  if (config.trustProxy) {
    const chain = c.req.header("x-forwarded-for");
    const last = chain?.split(",").pop()?.trim();
    if (last) return last;
  }
  const env = c.env as unknown as NodeEnv | undefined;
  const socket = env?.incoming?.socket?.remoteAddress;
  if (socket) return socket;
  return c.req.header("cf-connecting-ip") ?? "local";
}
