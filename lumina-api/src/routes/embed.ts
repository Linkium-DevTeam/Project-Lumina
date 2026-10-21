import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { config, providerDefault } from "../config.js";
import {
  createEmbed,
  deleteEmbed,
  getEmbed,
  createUser,
  getUserByDevice,
  listEmbeds,
  setUserEmbedPreset,
} from "../db.js";
import { encryptSecret, issueToken, newDeviceId } from "../crypto.js";
import { Errors } from "../errors.js";
import { isApiFormat, validateUpstreamUrl } from "../provider.js";
import type { Env } from "../env.js";

/**
 * 嵌入预设：站点主在服务端登记模型配置（Key 加密存放，永不出服务端），
 * 宿主页面只需一行 <script data-config="预设ID"> 即可接入。
 *
 * 管理接口  POST/GET/DELETE /api/v1/embeds      （Bearer LUMINA_ADMIN_TOKEN）
 * 公开接口  GET  /api/v1/embeds/:id/config      （仅公开字段，无 Key）
 * 访客会话  POST /api/v1/embeds/:id/session     （匿名访客注册并绑定预设）
 */
export const embedRoutes = new Hono<Env>();

async function adminAuth(c: import("hono").Context<Env>, next: () => Promise<void>) {
  const token = (c.req.header("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!config.adminToken || !token || token !== config.adminToken) {
    throw Errors.unauthorized("需要 LUMINA_ADMIN_TOKEN");
  }
  await next();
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

// ── 管理接口 ──

embedRoutes.post("/", adminAuth, async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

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

  const id = `emb_${randomBytes(6).toString("base64url")}`;
  const created = createEmbed({
    id,
    label,
    provider,
    model,
    base_url: baseUrl,
    format,
    ciphertext: encryptSecret(apiKey || "mock"),
    greeting,
  });
  return c.json({ success: true, code: "OK", message: null, data: publicView(created) });
});

embedRoutes.get("/", adminAuth, (c) => {
  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: { embeds: listEmbeds().map(publicView) },
  });
});

embedRoutes.delete("/:id", adminAuth, (c) => {
  const id = c.req.param("id") ?? "";
  if (!getEmbed(id)) throw Errors.notFound("预设不存在");
  deleteEmbed(id);
  return c.json({ success: true, code: "OK", message: null, data: null });
});

// ── 公开接口 ──

embedRoutes.get("/:id/config", (c) => {
  const e = getEmbed(c.req.param("id"));
  if (!e) throw Errors.notFound("嵌入配置不存在");
  return c.json({ success: true, code: "OK", message: null, data: publicView(e) });
});

embedRoutes.post("/:id/session", async (c) => {
  const e = getEmbed(c.req.param("id"));
  if (!e) throw Errors.notFound("嵌入配置不存在");

  const body = (await c.req.json().catch(() => ({}))) as { deviceId?: unknown };
  const deviceId =
    typeof body.deviceId === "string" && body.deviceId.length >= 8 && body.deviceId.length <= 128
      ? body.deviceId
      : newDeviceId();

  let user = getUserByDevice(deviceId);
  if (!user) {
    user = createUser(deviceId, e.label || "朋友", e.id);
  } else if (user.embed_preset_id !== e.id) {
    setUserEmbedPreset(user.id, e.id);
  }

  return c.json({
    success: true,
    code: "OK",
    message: null,
    data: {
      deviceId,
      token: issueToken(user.id),
      user: { id: user.id, nickname: user.nickname },
      ...publicView(e),
    },
  });
});
