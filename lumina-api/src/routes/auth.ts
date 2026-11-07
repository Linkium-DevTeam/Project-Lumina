import { Hono } from "hono";
import { store } from "../store/index.js";
import { issueToken, newDeviceId, verifyToken } from "../crypto.js";
import { parseDeviceSecret, resolveDeviceUser } from "../device.js";
import { Errors } from "../errors.js";
import type { UserDto } from "../types.js";
import type { Env } from "../env.js";

export const authRoutes = new Hono<Env>();

function toDto(u: { id: number; nickname: string; created_at: string }): UserDto {
  return { id: u.id, nickname: u.nickname, createdAt: u.created_at };
}

/**
 * 设备注册（幂等）：同一 deviceId 重复注册返回既有身份。
 * 但身份归属由 deviceSecret 把关——只报 deviceId 不再能重发 token。
 */
authRoutes.post("/register", async (c) => {
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const deviceId = typeof body.deviceId === "string" && body.deviceId ? body.deviceId : newDeviceId();
  const nickname =
    typeof body.nickname === "string" && body.nickname.trim()
      ? body.nickname.trim().slice(0, 24)
      : "旅人";

  if (deviceId.length > 128) throw Errors.badRequest("deviceId 过长");

  const providedSecret = parseDeviceSecret(body.deviceSecret);
  const { user, deviceSecret } = await resolveDeviceUser({
    deviceId,
    nickname,
    // 普通注册不绑定嵌入预设；既有用户的绑定不受影响
    embedPresetId: null,
    providedSecret,
  });

  const token = issueToken(user.id);
  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: {
      userId: user.id,
      token,
      user: toDto(user),
      deviceId,
      ...(deviceSecret ? { deviceSecret } : {}),
    },
  });
});

/** token 换身份（客户端启动时校验本地存储的 token）。 */
authRoutes.get("/whoami", requireAuth(), (c) => {
  const user = c.get("user");
  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: { user: toDto(user), aidMode: user.aid_mode === 1 },
  });
});

authRoutes.post("/aid-mode", requireAuth(), async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json().catch(() => ({}));
  if (typeof body.enabled !== "boolean") throw Errors.badRequest("enabled 必须为布尔值");
  await store.setAidMode(userId, body.enabled);
  return c.json({ success: true, code: "OK", message: null, data: { enabled: body.enabled } });
});

/** 解除嵌入预设绑定，回到普通路由（自有 Key / 互助池）。 */
authRoutes.post("/leave-embed", requireAuth(), async (c) => {
  const user = c.get("user");
  await store.setUserEmbedPreset(user.id, null);
  return c.json({ success: true, code: "OK", message: null, data: { ok: true } });
});

/** token 挂载中间件（供其他模块复用）。 */
export function requireAuth(): (c: import("hono").Context<Env>, next: () => Promise<void>) => Promise<void> {
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const userId = token ? verifyToken(token) : null;
    if (userId === null) throw Errors.unauthorized();
    const user = await store.getUser(userId);
    if (!user) throw Errors.unauthorized();
    c.set("userId", userId);
    c.set("user", user);
    await next();
  };
}
