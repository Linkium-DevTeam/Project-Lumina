import { Container, getContainer } from "@cloudflare/containers";

/**
 * Cloudflare Containers 入口：Worker 只做网关，应用跑在容器里。
 *
 * 这条路径的镜像与本地/Docker 完全一致（Dockerfile 同一份），
 * 因此 node:sqlite、WAL、事务、静态资源托管都原样可用——不需要 D1。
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
      // 容器只能被 Worker 访问：来自 Worker 的 x-forwarded-for 可以采信，
      // 否则所有访客会共用 "local" 一个限流桶。
      LUMINA_TRUST_PROXY: "true",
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

    // 浏览器 → Cloudflare 边缘带的是 cf-connecting-ip；容器内部看不到它，
    // 转成 x-forwarded-for 传给应用（应用侧 LUMINA_TRUST_PROXY=true 才采信）。
    const ip = request.headers.get("cf-connecting-ip");
    if (!ip) return container.fetch(request);

    const headers = new Headers(request.headers);
    headers.set("x-forwarded-for", ip);
    return container.fetch(new Request(request, { headers }));
  },
};
