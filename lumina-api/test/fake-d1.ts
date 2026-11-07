import { DatabaseSync } from "node:sqlite";
import type { D1Like, D1ResultLike, D1StmtLike } from "../src/store/d1.js";

/**
 * 用 node:sqlite 冒充 D1，形状与 Cloudflare 的 D1 API 一致：
 * `prepare().bind().first()/all()/run()` + `batch()`（批量原子）。
 *
 * 目的：让 D1 适配器（SQL 文本、batch 语义、last_row_id 回查）能在离线测试里被真实执行，
 * 而不是"部署上去才知道 SQL 写错"。
 */
class FakeStmt implements D1StmtLike {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly args: unknown[] = [],
  ) {}

  bind(...values: unknown[]): D1StmtLike {
    return new FakeStmt(this.db, this.sql, values);
  }

  async first<T = unknown>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...(this.args as never[]));
    return (row as T | undefined) ?? null;
  }

  async all<T = unknown>(): Promise<D1ResultLike<T>> {
    const rows = this.db.prepare(this.sql).all(...(this.args as never[]));
    return { results: rows as T[], success: true };
  }

  async run(): Promise<D1ResultLike> {
    const r = this.db.prepare(this.sql).run(...(this.args as never[]));
    return {
      success: true,
      meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) },
    };
  }
}

export class FakeD1 implements D1Like {
  constructor(private readonly sqlite: DatabaseSync) {}

  prepare(sql: string): D1StmtLike {
    return new FakeStmt(this.sqlite, sql);
  }

  /** D1 的 batch 是"一个事务里的多条语句"——这里用 BEGIN/COMMIT 复刻同样语义 */
  async batch(stmts: D1StmtLike[]): Promise<D1ResultLike[]> {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const out: D1ResultLike[] = [];
      for (const s of stmts) out.push(await s.run());
      this.sqlite.exec("COMMIT");
      return out;
    } catch (e) {
      this.sqlite.exec("ROLLBACK");
      throw e;
    }
  }
}

export function openFakeD1(path: string): { d1: FakeD1; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(path);
  sqlite.exec("PRAGMA foreign_keys = ON");
  return { d1: new FakeD1(sqlite), sqlite };
}
