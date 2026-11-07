import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

/**
 * 手写 20 行的 .env 加载（不引入 dotenv 依赖）。
 *
 * 必须是 Node 入口的第一个 import：config.ts 在模块求值时就要读到环境变量。
 * Workers 入口没有文件系统，也不会引用本文件——那边由 wrangler vars / secrets 提供。
 */
function loadDotEnv(): void {
  const p = resolve(process.cwd(), ".env");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    const key = m[1]!;
    if (!(key in process.env)) {
      process.env[key] = m[2]!.replace(/^["']|["']$/g, "");
    }
  }
}

loadDotEnv();
