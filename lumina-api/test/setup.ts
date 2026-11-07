import { createSqliteStore } from "../src/store/sqlite.js";
import { useStore } from "../src/store/index.js";

// 测试跑的是 Node 后端（与本地/Docker/Containers 一致）。
// 入口 src/index.ts 做同样的事；Workers 入口换成 createD1Store。
await useStore(createSqliteStore());
