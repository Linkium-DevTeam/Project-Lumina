export interface BizErrorMeta {
  /** 上游明确判定为「密钥不可用」（401/402/403 或 invalid api key），用于累计 Key 的 fail_count */
  authFailure?: boolean;
  /** 面向客户端的错误类别（如 "HTTP 401" / "TIMEOUT"），不含上游原文 */
  category?: string;
}

export class BizError extends Error {
  authFailure: boolean;
  category?: string;

  constructor(
    public code: string,
    message: string,
    public status: number = 400,
    meta: BizErrorMeta = {},
  ) {
    super(message);
    this.authFailure = meta.authFailure ?? false;
    this.category = meta.category;
  }
}

export const Errors = {
  unauthorized: (msg = "请先登录") => new BizError("UNAUTHORIZED", msg, 401),
  /** 设备凭证校验失败：知道 deviceId 不足以接管账号 */
  deviceAuthFailed: (msg = "设备凭证校验失败，请重新注册或使用本设备的原凭证") =>
    new BizError("DEVICE_AUTH_FAILED", msg, 401),
  forbidden: (msg = "没有权限") => new BizError("FORBIDDEN", msg, 403),
  notFound: (msg = "资源不存在") => new BizError("NOT_FOUND", msg, 404),
  conflict: (msg: string) => new BizError("CONFLICT", msg, 409),
  badRequest: (msg: string) => new BizError("BAD_REQUEST", msg, 400),
  rateLimited: (msg = "太快了，先深呼吸，稍后再试") =>
    new BizError("RATE_LIMITED", msg, 429),
  providerUnavailable: (msg = "当前没有可用的 AI 提供商，稍后再试或添加自有 Key") =>
    new BizError("PROVIDER_UNAVAILABLE", msg, 503),
  upstream: (msg: string, meta: BizErrorMeta = {}) => new BizError("UPSTREAM_ERROR", msg, 502, meta),
};
