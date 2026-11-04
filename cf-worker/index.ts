import { Container, getContainer } from "@cloudflare/containers";

/**
 * 微光 Lumina 容器（Cloudflare Containers）。
 * 容器内运行 lumina-api（Hono + 内置 SQLite，单进程，监听 8787）。
 */
export class LuminaContainer extends Container {
  /** 容器内应用监听端口 */
  defaultPort = 8787;
  /** 空闲 15 分钟后休眠；下次请求冷启动（约数秒） */
  sleepAfter = "15m";

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Worker Secret → 容器环境变量（Master Key 不进 git / 不进 wrangler.jsonc）
    this.env = {
      ...(env.LUMINA_MASTER_KEY ? { LUMINA_MASTER_KEY: env.LUMINA_MASTER_KEY } : {}),
      ...(env.LUMINA_MOCK ? { LUMINA_MOCK: env.LUMINA_MOCK } : {}),
      ...(env.LUMINA_ADMIN_TOKEN ? { LUMINA_ADMIN_TOKEN: env.LUMINA_ADMIN_TOKEN } : {}),
      LUMINA_DB_PATH: "/app/lumina-api/data/lumina.db",
    };
  }
}

export interface Env {
  /** containers[].class_name 生成的绑定 */
  LuminaContainer: DurableObjectNamespace<LuminaContainer>;
  /** wrangler secret put LUMINA_MASTER_KEY */
  LUMINA_MASTER_KEY?: string;
  LUMINA_MOCK?: string;
  LUMINA_ADMIN_TOKEN?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // 固定单实例：所有请求共享同一个容器（同一份 SQLite 与会话状态）
    const container = getContainer(env.LuminaContainer, "shared");
    return container.fetch(request);
  },
};
