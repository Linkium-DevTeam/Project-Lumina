import { Hono } from "hono";
import { createHash, randomBytes } from "node:crypto";
import { config, providerDefault } from "../config.js";
import { store } from "../store/index.js";
import { encryptSecret, issueToken, newDeviceId, safeEqual } from "../crypto.js";
import { parseDeviceSecret, resolveDeviceUser } from "../device.js";
import { BizError, Errors } from "../errors.js";
import { isApiFormat, isOfficialBaseUrl, validateUpstreamUrl } from "../provider.js";
import type { Env } from "../env.js";

/**
 * 嵌入预设：站点主在服务端登记模型配置（Key 加密存放，永不出服务端），
 * 宿主页面只需一行 <script data-config="预设ID"> 即可接入。
 *
 * 管理接口    POST/GET/DELETE /api/v1/embeds        （Bearer LUMINA_ADMIN_TOKEN）
 * 匿名临时    POST /api/v1/embeds/temp              （无鉴权；TTL 过期自动失效，
 *                                                    数量上限保护；返回一次性
 *                                                    manageToken 可删除自己创建的预设）
 * 公开接口    GET  /api/v1/embeds/:id/config        （仅公开字段，无 Key）
 * 访客会话    POST /api/v1/embeds/:id/session       （匿名访客注册并绑定预设）
 */
export const embedRoutes = new Hono<Env>();

function isAdmin(c: import("hono").Context<Env>): boolean {
  const token = (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return !!config.adminToken && !!token && safeEqual(token, config.adminToken);
}

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

/**
 * 过期临时预设的物理清理：每小时最多一次，由访问触发。
 * 不用 setInterval —— Workers 没有常驻定时器，惰性清理才能两边通用。
 */
let lastPurge = 0;
async function maybePurge(): Promise<void> {
  const now = Date.now();
  if (now - lastPurge < 3_600_000) return;
  lastPurge = now;
  try {
    await store.purgeExpiredEmbeds();
  } catch {
    // 清理是尽力而为，失败不该影响请求
  }
}

function publicView(e: {
  id: string;
  label: string;
  provider: string;
  model: string;
  greeting: string;
}) {
  return {
    id: e.id,
    label: e.label,
    provider: e.provider,
    providerLabel: providerDefault(e.provider)?.label ?? e.provider,
    model: e.model,
    greeting: e.greeting,
  };
}

interface PresetInput {
  provider: string;
  model: string;
  baseUrl: string | null;
  format: string;
  apiKey: string;
  label: string;
  greeting: string;
}

function validatePreset(body: Record<string, unknown>): PresetInput {
  const provider = typeof body.provider === "string" ? body.provider : "";
  if (!/^[a-z0-9_-]{1,32}$/.test(provider)) throw Errors.badRequest("provider 非法");
  if (provider !== "custom" && provider !== "mock" && !providerDefault(provider)) {
    throw Errors.badRequest(`未知提供商：${provider}`);
  }

  const model =
    typeof body.model === "string" && body.model.trim()
      ? body.model.trim().slice(0, 64)
      : provider === "mock"
        ? "lumina-mock"
        : (providerDefault(provider)?.defaultModel ?? "");
  if (!model) throw Errors.badRequest("必须指定 model");

  const baseUrl =
    typeof body.baseUrl === "string" && body.baseUrl.trim() ? body.baseUrl.trim() : null;
  if (provider === "custom" && !baseUrl) throw Errors.badRequest("custom 提供商必须指定 baseUrl");
  if (baseUrl) validateUpstreamUrl(baseUrl);

  const format = body.format ?? "openai";
  if (!isApiFormat(format)) throw Errors.badRequest("format 仅支持 openai / anthropic / gemini");

  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (provider !== "mock" && (apiKey.length < 8 || apiKey.length > 512)) {
    throw Errors.badRequest("apiKey 长度非法");
  }

  const label = typeof body.label === "string" ? body.label.slice(0, 40) : "";
  const greeting = typeof body.greeting === "string" ? body.greeting.slice(0, 200) : "";
  return { provider, model, baseUrl, format, apiKey, label, greeting };
}

// ── 管理接口 ──

embedRoutes.post("/", async (c) => {
  if (!isAdmin(c)) throw Errors.unauthorized("需要 LUMINA_ADMIN_TOKEN");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const input = validatePreset(body);

  const id = `emb_${randomBytes(6).toString("base64url")}`;
  const created = await store.createEmbed({
    id,
    label: input.label,
    provider: input.provider,
    model: input.model,
    base_url: input.baseUrl,
    format: input.format,
    ciphertext: encryptSecret(input.apiKey || "mock"),
    greeting: input.greeting,
    manage_hash: null,
    expires_at: null,
  });
  return c.json({ success: true, code: "OK", message: null, data: publicView(created) });
});

embedRoutes.get("/", async (c) => {
  if (!isAdmin(c)) throw Errors.unauthorized("需要 LUMINA_ADMIN_TOKEN");
  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: { embeds: (await store.listEmbeds()).map(publicView) },
  });
});

embedRoutes.delete("/:id", async (c) => {
  const id = c.req.param("id") ?? "";
  const embed = await store.getEmbed(id);
  if (!embed) throw Errors.notFound("预设不存在");

  if (!isAdmin(c)) {
    // 非管理员：可用创建时返回的一次性 manageToken 删除自己的预设
    const token = c.req.header("x-embed-token") ?? "";
    if (!embed.manage_hash || !token || !safeEqual(hashToken(token), embed.manage_hash)) {
      throw Errors.unauthorized("需要 LUMINA_ADMIN_TOKEN 或创建时返回的 manageToken");
    }
  }
  await store.deleteEmbed(id);
  return c.json({ success: true, code: "OK", message: null, data: null });
});

// ── 匿名临时预设（无鉴权）──

embedRoutes.post("/temp", async (c) => {
  if (config.embedTempTtlHours <= 0) {
    throw new BizError("FORBIDDEN", "本服务器未开放匿名临时嵌入", 403);
  }
  await maybePurge();
  const live = await store.countLiveEmbeds();
  if (live >= config.embedTempLimit) {
    throw new BizError("RATE_LIMITED", "临时嵌入预设已达上限，稍后再试", 429);
  }
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const input = validatePreset(body);

  // 匿名预设会把创建者的上游地址用在所有访客身上：只允许官方域名，
  // 否则就是把陌生人的对话引到自定义中转服务器。
  if (!isOfficialBaseUrl(input.provider, input.baseUrl)) {
    throw Errors.badRequest("匿名临时预设只允许官方域名，含自定义中转地址的预设请用管理接口创建");
  }

  const id = `emb_${randomBytes(6).toString("base64url")}`;
  const manageToken = randomBytes(18).toString("base64url");
  const expiresAt = new Date(Date.now() + config.embedTempTtlHours * 3_600_000).toISOString();

  await store.createEmbed({
    id,
    label: input.label,
    provider: input.provider,
    model: input.model,
    base_url: input.baseUrl,
    format: input.format,
    ciphertext: encryptSecret(input.apiKey || "mock"),
    greeting: input.greeting,
    manage_hash: hashToken(manageToken),
    expires_at: expiresAt,
  });
  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: {
      id,
      manageToken,
      expiresAt,
      ttlHours: config.embedTempTtlHours,
      provider: input.provider,
      providerLabel: providerDefault(input.provider)?.label ?? input.provider,
      model: input.model,
    },
  });
});

// ── 公开接口 ──

embedRoutes.get("/:id/config", async (c) => {
  await maybePurge();
  const e = await store.getEmbedLive(c.req.param("id") ?? "");
  if (!e) throw Errors.notFound("嵌入配置不存在或已过期");
  return c.json({ success: true, code: "OK", message: null, data: publicView(e) });
});

embedRoutes.post("/:id/session", async (c) => {
  const e = await store.getEmbedLive(c.req.param("id") ?? "");
  if (!e) throw Errors.notFound("嵌入配置不存在或已过期");

  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as {
    deviceId?: unknown;
    deviceSecret?: unknown;
  };
  const deviceId =
    typeof body.deviceId === "string" && body.deviceId.length >= 8 && body.deviceId.length <= 128
      ? body.deviceId
      : newDeviceId();
  const providedSecret = parseDeviceSecret(body.deviceSecret);

  const { user, deviceSecret, created } = await resolveDeviceUser({
    deviceId,
    nickname: e.label || "朋友",
    embedPresetId: e.id,
    providedSecret,
  });

  // 本人凭证确认过的老访客：允许把绑定切到当前预设
  if (!created && user.embed_preset_id !== e.id) {
    await store.setUserEmbedPreset(user.id, e.id);
  }

  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: {
      deviceId,
      token: issueToken(user.id),
      user: { id: user.id, nickname: user.nickname },
      ...(deviceSecret ? { deviceSecret } : {}),
      ...publicView(e),
    },
  });
});
