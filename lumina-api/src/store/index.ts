import type { Store } from "./port.js";

export type { Store, TurnInput } from "./port.js";
export type { ArchiveRow, ChatLogRow, EmbedRow, KeyRow, LogExtra, MoodRow, UserRow } from "./rows.js";
export { today } from "./schema.js";

/**
 * 存储后端的选择发生在「宿主入口」，不发生在业务代码里：
 * - `src/index.ts`（Node/Docker/Containers）→ createSqliteStore()
 * - `cf-worker/d1.ts`（Workers）→ createD1Store(env.DB)
 *
 * 业务代码只认 `store` 这个门面，因此同一份路由在两种运行时下都能跑。
 */
let backend: Store | null = null;
let ready: Promise<void> | null = null;

/** 安装后端并建表。重复调用是幂等的（第二次只是复用已完成的初始化）。 */
export function useStore(next: Store): Promise<void> {
  backend = next;
  ready = next.init();
  return ready;
}

export function currentStore(): Store {
  if (!backend) throw new Error("[lumina] store 尚未安装：入口需先调用 useStore()");
  return backend;
}

/**
 * 门面：把调用转发给当前后端。
 * 用 Proxy 而不是逐个手写转发，避免接口加方法时两边不同步。
 */
export const store: Store = new Proxy({} as Store, {
  get(_target, prop: string | symbol) {
    const current = currentStore();
    if (prop === "kind") return current.kind;
    const value = (current as unknown as Record<string | symbol, unknown>)[prop];
    if (typeof value !== "function") return value;
    return (...args: unknown[]) =>
      (value as (...a: unknown[]) => unknown).apply(current, args);
  },
});
