import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // 测试文件共享同一个 SQLite 文件，必须串行执行避免写竞争。
    // 注意：它属于 test 配置项，写到 defineConfig 顶层会被静默忽略。
    fileParallelism: false,
    env: {
      LUMINA_MASTER_KEY: "test-master-key-0123456789abcdef-0123456789abcdef",
      LUMINA_ADMIN_TOKEN: "test-admin-token",
      LUMINA_DB_PATH: "./data/test.db",
      LUMINA_MOCK: "true",
      LUMINA_POOL_DAILY_LIMIT: "3",
      LUMINA_EMBED_TEMP_LIMIT: "3",
    },
    testTimeout: 20000,
    // 建表 + 首次打开 SQLite 在 Windows/CI 上偶尔超过默认 10s（杀毒软件拖慢文件 IO）
    hookTimeout: 30000,
  },
});
