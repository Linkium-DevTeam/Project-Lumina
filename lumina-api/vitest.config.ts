import { defineConfig } from "vitest/config";

export default defineConfig({
  // 测试文件共享同一个 SQLite 文件，必须串行执行避免写竞争
  fileParallelism: false,
  test: {
    include: ["test/**/*.test.ts"],
    env: {
      LUMINA_MASTER_KEY: "test-master-key-0123456789abcdef-0123456789abcdef",
      LUMINA_ADMIN_TOKEN: "test-admin-token",
      LUMINA_DB_PATH: "./data/test.db",
      LUMINA_MOCK: "true",
      LUMINA_POOL_DAILY_LIMIT: "3",
      LUMINA_EMBED_TEMP_LIMIT: "3",
    },
    testTimeout: 20000,
  },
});
