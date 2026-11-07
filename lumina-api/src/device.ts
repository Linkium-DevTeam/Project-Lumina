import { hashDeviceSecret, newDeviceSecret, safeEqual } from "./crypto.js";
import { Errors } from "./errors.js";
import { store } from "./store/index.js";
import type { UserRow } from "./store/rows.js";

/** 设备密钥最短长度：足够抵抗枚举，又不至于让客户端难存。 */
export const MIN_DEVICE_SECRET_LENGTH = 16;
export const MAX_DEVICE_SECRET_LENGTH = 512;

export interface DeviceResolution {
  user: UserRow;
  /** 仅在「本次新建用户」或「旧用户首次绑定」时返回明文，之后不再回传 */
  deviceSecret?: string;
  created: boolean;
}

/**
 * 设备身份解析：deviceId 不再是凭证，deviceSecret 才是。
 *
 * - 新 deviceId：创建用户；客户端自带合法密钥则用它，否则服务端签发。
 * - 老 deviceId：必须携带匹配的 deviceSecret，否则 401（知道 deviceId 也接管不了账号）。
 * - 升级前的旧行（device_secret 为 NULL）：首次带合法密钥时绑定，之后同样强校验——
 *   这是迁移兼容，不绑定会让老用户永久失去身份。
 */
export async function resolveDeviceUser(opts: {
  deviceId: string;
  nickname: string;
  embedPresetId: string | null;
  providedSecret?: string;
}): Promise<DeviceResolution> {
  const existing = await store.getUserByDevice(opts.deviceId);

  if (!existing) {
    const secret = opts.providedSecret ?? newDeviceSecret();
    const user = await store.createUser(
      opts.deviceId,
      opts.nickname,
      opts.embedPresetId,
      hashDeviceSecret(secret),
    );
    return { user, deviceSecret: secret, created: true };
  }

  if (!opts.providedSecret) throw Errors.deviceAuthFailed();
  const hash = hashDeviceSecret(opts.providedSecret);

  if (existing.device_secret) {
    if (!safeEqual(existing.device_secret, hash)) throw Errors.deviceAuthFailed();
    return { user: existing, created: false };
  }

  await store.setUserDeviceSecret(existing.id, hash);
  return { user: { ...existing, device_secret: hash }, created: false };
}

/** 路由层共用的 deviceSecret 入参校验。 */
export function parseDeviceSecret(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw Errors.badRequest("deviceSecret 非法");
  if (raw.length < MIN_DEVICE_SECRET_LENGTH || raw.length > MAX_DEVICE_SECRET_LENGTH) {
    throw Errors.badRequest(`deviceSecret 长度需在 ${MIN_DEVICE_SECRET_LENGTH}~${MAX_DEVICE_SECRET_LENGTH} 之间`);
  }
  return raw;
}
