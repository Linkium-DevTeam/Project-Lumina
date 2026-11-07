// 必须是第一个 import：.env 要在 config.ts 求值前注入 process.env
import "./node/dotenv.js";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config, masterKeyProblem } from "./config.js";
import { buildApp } from "./app.js";
import { createSqliteStore } from "./store/sqlite.js";
import { currentStore, useStore } from "./store/index.js";

/**
 * Node 宿主入口：本地 / Docker / Cloudflare Containers 共用。
 * 存储用 node:sqlite（进程内嵌、单文件、无外部依赖）。
 */
const problem = masterKeyProblem();
if (problem) {
  console.error(`[lumina] ${problem}`);
  process.exit(1);
}

// 建表 + 迁移。之后才开始接请求，避免冷启动第一条请求打到半成品库上。
await useStore(createSqliteStore());

const app = buildApp();

// ── 单进程托管前端静态资源（自托管 = 一条命令）──
// 三种运行形态：monorepo 源码（../lumina-web/dist）、npm 安装包（包内 web-dist）、用户自备（cwd/web-dist）
const here = dirname(fileURLToPath(import.meta.url));
const webDist =
  [
    resolve(process.cwd(), "../lumina-web/dist"),
    resolve(here, "../web-dist"),
    resolve(process.cwd(), "web-dist"),
  ].find((p) => existsSync(p)) ?? resolve(process.cwd(), "../lumina-web/dist");

// SPA 入口只读一次：前端重新构建后重启进程即可，避免每个请求都读盘
const indexHtml = (() => {
  const p = resolve(webDist, "index.html");
  return existsSync(p) ? readFileSync(p, "utf8") : null;
})();

app.use("*", serveStatic({ root: webDist }));

app.get("*", (c) => {
  // SPA 回退：非 API 路径统一回 index.html
  if (c.req.path.startsWith("/api/")) {
    return c.json({ success: false, code: "NOT_FOUND", message: "接口不存在", data: null }, 404);
  }
  if (indexHtml === null) {
    return c.text("lumina-web 尚未构建：请先运行 npm run build", 404);
  }
  return c.html(indexHtml);
});

const isLoopback =
  config.host === "127.0.0.1" || config.host === "::1" || config.host === "localhost";

const server = serve(
  { fetch: app.fetch, port: config.port, hostname: config.host },
  (info) => {
    console.log(`
  🕯️  微光 Lumina v2.0 已点亮
      监听地址   http://${config.host}:${info.port}
      数据文件   ${config.dbPath}
      演示模式   ${config.mock ? "开启（mock 提供商）" : "关闭"}
      反向代理   ${config.trustProxy ? "信任 x-forwarded-for" : "不信任 x-forwarded-for"}
  `);
    if (!isLoopback) {
      console.warn(
        `[lumina] 警告：服务已绑定到 ${config.host}，不再只有本机能访问。\n` +
          "  请务必置于反向代理与 TLS 之后，并只开放必要端口。",
      );
    }
  },
);

function shutdown(): void {
  console.log("\n[lumina] 吹灭蜡烛，晚安。");
  server.close(() => {
    void currentStore().close().finally(() => process.exit(0));
  });
  setTimeout(() => {
    void currentStore().close().finally(() => process.exit(0));
  }, 2000).unref();
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, shutdown);
}
