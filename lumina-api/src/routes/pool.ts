import { Hono } from "hono";
import { config } from "../config.js";
import { store, today } from "../store/index.js";
import type { PoolStatusDto } from "../types.js";
import type { Env } from "../env.js";
import { requireAuth } from "./auth.js";

export const poolRoutes = new Hono<Env>();

poolRoutes.use("*", requireAuth());

poolRoutes.get("/", async (c) => {
  const userId = c.get("userId");
  const user = c.get("user");
  const day = today();
  const [poolKeys, usedToday] = await Promise.all([
    store.countPoolKeys(),
    store.getPoolUsage(userId, day),
  ]);
  const status: PoolStatusDto = {
    poolKeys,
    aidMode: user.aid_mode === 1,
    poolDailyLimit: config.poolDailyLimit,
    usedToday,
  };
  return c.json({ success: true, code: "OK", message: null, data: status });
});
