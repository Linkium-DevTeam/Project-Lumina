import type { Hono } from "hono";

/**
 * Cloudflare Workers 入口（不启容器，直接跑在边缘）。
 *
 * 与 container.ts 的区别只有存储：
 * - 这里用 D1（异步、无交互式事务、只能在 Workers 里绑定）
 * - 容器/本地用 node:sqlite
 * 路由、鉴权、加密、SSE 全部复用同一份 lumina-api 代码。
 *
 * 部署：wrangler deploy --config wrangler.d1.jsonc
 */

export interface Env {
  /** D1 绑定（wrangler.d1.jsonc 里的 d1_databases[].binding） */
  DB: unknown;
  /** 前端静态资源（assets 绑定，由平台直接返回，Worker 不参与） */
  ASSETS?: { fetch(request: Request): Promise<Response> };
  LUMINA_MASTER_KEY?: string;
  LUMINA_MOCK?: string;
  LUMINA_ADMIN_TOKEN?: string;
  LUMINA_POOL_DAILY_LIMIT?: string;
  LUMINA_EMBED_TEMP_TTL_HOURS?: string;
  LUMINA_EMBED_TEMP_LIMIT?: string;
  LUMINA_CORS_ORIGIN?: string;
  LUMINA_TRUST_PROXY?: string;
}

/**
 * 把绑定注入 process.env：config.ts 读的是环境变量，
 * 这样两种运行时（Node 的 process.env / Workers 的 bindings）共用同一套配置解析。
 */
function seedProcessEnv(env: Env): void {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  if (!proc) return; // 未开 nodejs_compat 时会在下面报明确错误
  proc.env ??= {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string" && proc.env[key] === undefined) {
      proc.env[key] = value;
    }
  }
}

let booting: Promise<Hono> | null = null;

async function boot(env: Env): Promise<Hono> {
  seedProcessEnv(env);

  // 动态 import：确保 config.ts 求值时 process.env 已经注入
  const [{ buildApp }, { useStore }, { createD1Store }] = await Promise.all([
    import("../lumina-api/src/app"),
    import("../lumina-api/src/store/index"),
    import("../lumina-api/src/store/d1"),
  ]);

  // 建表 / 迁移（每个 isolate 一次；D1 侧是 CREATE TABLE IF NOT EXISTS 的 batch）
  await useStore(createD1Store(env.DB as never));
  return buildApp();
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!env.LUMINA_MASTER_KEY) {
      return Response.json(
        {
          success: false,
          code: "MISCONFIGURED",
          message: "缺少 LUMINA_MASTER_KEY：请执行 wrangler secret put LUMINA_MASTER_KEY",
          data: null,
        },
        { status: 500 },
      );
    }

    booting ??= boot(env).catch((e: unknown) => {
      // 启动失败时清掉缓存，让下一次请求重试（而不是把 isolate 永久钉死）
      booting = null;
      throw e;
    });

    const app = await booting;
    return app.fetch(request, env as never, ctx);
  },
};
