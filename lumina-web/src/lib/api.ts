/** 与 lumina-api/src/types.ts 保持镜像。 */

export type Emotion =
  | "calm"
  | "joy"
  | "love"
  | "sad"
  | "anxious"
  | "angry"
  | "lonely"
  | "hopeful"
  | "tired";

export interface Mood {
  emotion: Emotion;
  intensity: number;
}

/** 救助卡片：模型检出危机信号时随回复附带。 */
export interface CareInfo {
  level: "gentle" | "urgent";
  minor?: boolean;
}

/** 上游回传的 token 用量（上游不报时为 null）。 */
export interface UsageInfo {
  promptTokens: number;
  completionTokens: number;
}

export interface UserDto {
  id: number;
  nickname: string;
  createdAt: string;
}

export interface KeyDto {
  id: number;
  provider: string;
  model: string;
  status: "private" | "pool";
  format: string;
  label: string;
  createdAt: string;
  donatedAt: string | null;
}

export interface ProviderDto {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
}

export interface PoolStatusDto {
  poolKeys: number;
  aidMode: boolean;
  poolDailyLimit: number;
  usedToday: number;
}

export interface ChatResultDto {
  text: string;
  mood: Mood;
  provider: string;
  model: string;
  source: "own" | "pool" | "mock";
  usage: UsageInfo | null;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
  care?: CareInfo | null;
  /** 仅助手回复有：这一轮的 token 用量 */
  usage?: UsageInfo | null;
}

export interface MemoryNote {
  id: string;
  text: string;
  enabled: boolean;
}

export const MAX_MEMORIES = 8;
export const MAX_MEMORY_LEN = 100;

// ── 存储 ──

/**
 * 存储命名空间：嵌入弹窗（window.open 的顶层窗口）无法被宿主站点分区，
 * 用宿主 origin 做键后缀，让不同站点的 badge 弹窗各自持有独立身份与历史。
 */
let NS = "lumina";

/**
 * localStorage 不可用（隐私模式 / 禁用存储 / 分区限制）时的会话级内存降级。
 * 写入始终镜像到内存：某些浏览器 getItem 可用但 setItem 抛错，
 * 只读 null 的话 deviceId 会每次访问都重新生成，身份彻底不稳定。
 */
const mem = new Map<string, string>();

function readKey(key: string): string | null {
  try {
    const v = localStorage.getItem(key);
    if (v !== null) return v;
  } catch {
    // 忽略：走内存降级
  }
  return mem.get(key) ?? null;
}

function writeKey(key: string, value: string | null): void {
  if (value === null) mem.delete(key);
  else mem.set(key, value);
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // 忽略：仅内存保存（本会话有效）
  }
}

export const store = {
  setNamespace(ns: string) {
    NS = ns ? `lumina.${encodeURIComponent(ns)}` : "lumina";
  },
  get token() {
    return readKey(`${NS}.token`) ?? "";
  },
  set token(v: string) {
    writeKey(`${NS}.token`, v || null);
  },
  get deviceId() {
    let id = readKey(`${NS}.device`);
    if (!id) {
      id = crypto.randomUUID();
      writeKey(`${NS}.device`, id);
    }
    return id;
  },
  /** 设备凭证：同 deviceId 再次注册/建会话必须带回，服务端签发。 */
  get deviceSecret() {
    return readKey(`${NS}.deviceSecret`) ?? "";
  },
  set deviceSecret(v: string) {
    writeKey(`${NS}.deviceSecret`, v || null);
  },
  /** 旧身份不可恢复时换一个新设备（deviceSecret 随之作废，需先清空）。 */
  resetDevice() {
    writeKey(`${NS}.device`, crypto.randomUUID());
  },
  get nickname() {
    return readKey(`${NS}.nickname`) ?? "";
  },
  set nickname(v: string) {
    writeKey(`${NS}.nickname`, v || null);
  },
  get server() {
    return readKey("lumina.server") ?? "";
  },
  set server(v: string) {
    writeKey("lumina.server", v || null);
  },
  get autoRead() {
    return readKey(`${NS}.autoRead`) === "1";
  },
  set autoRead(v: boolean) {
    writeKey(`${NS}.autoRead`, v ? "1" : "0");
  },
  get voiceMode(): "browser" | "server" {
    return readKey(`${NS}.voiceMode`) === "server" ? "server" : "browser";
  },
  set voiceMode(v: "browser" | "server") {
    writeKey(`${NS}.voiceMode`, v);
  },
  get voiceURI() {
    return readKey(`${NS}.voiceURI`) ?? "";
  },
  set voiceURI(v: string) {
    writeKey(`${NS}.voiceURI`, v || null);
  },
  get voiceRate(): number {
    const raw = Number(readKey(`${NS}.voiceRate`));
    return Number.isFinite(raw) && raw >= 0.7 && raw <= 1.4 ? raw : 0.95;
  },
  set voiceRate(v: number) {
    const clamped = Math.min(1.4, Math.max(0.7, Math.round(v * 20) / 20));
    writeKey(`${NS}.voiceRate`, String(clamped));
  },
  get memories(): MemoryNote[] {
    const raw = readKey(`${NS}.memories`);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const out: MemoryNote[] = [];
      for (const item of parsed.slice(0, MAX_MEMORIES)) {
        if (!item || typeof item.id !== "string" || typeof item.text !== "string") continue;
        const text = item.text.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_MEMORY_LEN);
        if (!text) continue;
        out.push({ id: item.id, text, enabled: item.enabled !== false });
      }
      return out;
    } catch {
      return [];
    }
  },
  set memories(list: MemoryNote[]) {
    const clean = list
      .slice(0, MAX_MEMORIES)
      .map((item) => ({
        id: item.id,
        text: item.text.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_MEMORY_LEN),
        enabled: item.enabled !== false,
      }))
      .filter((item) => item.text.length > 0);
    writeKey(`${NS}.memories`, clean.length > 0 ? JSON.stringify(clean) : null);
  },
  activeMemories(): string[] {
    return this.memories.filter((m) => m.enabled).map((m) => m.text);
  },
  clear() {
    writeKey(`${NS}.token`, null);
    writeKey(`${NS}.nickname`, null);
    writeKey(`${NS}.deviceSecret`, null);
  },
};

export function baseUrl(): string {
  return store.server.replace(/\/+$/, "");
}

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** 身份类错误（token 失效 / 设备凭证不匹配）——只有这类才应清除本地身份。 */
export function isAuthError(e: unknown): boolean {
  return (
    e instanceof ApiError &&
    (e.status === 401 || e.code === "UNAUTHORIZED" || e.code === "DEVICE_AUTH_FAILED")
  );
}

export interface CallOptions {
  signal?: AbortSignal;
  priority?: "high" | "low" | "auto";
}

async function call<T>(
  method: string,
  path: string,
  body?: unknown,
  opts?: CallOptions,
): Promise<T> {
  const init: RequestInit & { priority?: string } = {
    method,
    headers: {
      "content-type": "application/json",
      ...(store.token ? { authorization: `Bearer ${store.token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: opts?.signal,
  };
  if (opts?.priority) init.priority = opts.priority;
  const res = await fetch(baseUrl() + path, init);
  const data = (await res.json().catch(() => null)) as
    | { success: boolean; code: string; message: string | null; data: T }
    | null;
  if (!data) throw new ApiError("NETWORK", "连不上服务器，请检查网络或服务器地址", res.status);
  if (!data.success) throw new ApiError(data.code, data.message ?? "请求失败", res.status);
  return data.data;
}

// ── 接口 ──

export const api = {
  async register(nickname: string): Promise<{ user: UserDto; token: string }> {
    type Registered = { user: UserDto; token: string; deviceSecret?: string };
    const attempt = async (deviceId: string): Promise<Registered> => {
      const d = await call<Registered>("POST", "/api/v1/auth/register", {
        deviceId,
        nickname,
        ...(store.deviceSecret ? { deviceSecret: store.deviceSecret } : {}),
      });
      if (d.deviceSecret) store.deviceSecret = d.deviceSecret;
      return d;
    };

    let d: Registered;
    try {
      d = await attempt(store.deviceId);
    } catch (e) {
      // 设备凭证不可恢复：弃用旧身份，换新 deviceId 重注册一次（避免死循环只重试一次）
      if (!(e instanceof ApiError) || e.code !== "DEVICE_AUTH_FAILED") throw e;
      store.deviceSecret = "";
      store.resetDevice();
      d = await attempt(store.deviceId);
    }
    store.token = d.token;
    store.nickname = d.user.nickname;
    return { user: d.user, token: d.token };
  },

  async me(opts?: CallOptions): Promise<{ user: UserDto; aidMode: boolean }> {
    return call("GET", "/api/v1/me", undefined, opts);
  },

  async setAidMode(enabled: boolean): Promise<void> {
    await call("POST", "/api/v1/auth/aid-mode", { enabled });
  },

  listKeys: () => call<{ keys: KeyDto[] }>("GET", "/api/v1/keys"),
  providers: () => call<{ providers: ProviderDto[] }>("GET", "/api/v1/keys/providers"),

  addKey: (input: {
    provider: string;
    model?: string;
    baseUrl?: string;
    format?: "openai" | "anthropic" | "gemini";
    apiKey: string;
    label?: string;
  }) => call<KeyDto>("POST", "/api/v1/keys", input),

  deleteKey: (id: number) => call<null>("DELETE", `/api/v1/keys/${id}`),
  donateKey: (id: number) => call<KeyDto>("POST", `/api/v1/keys/${id}/donate`),
  withdrawKey: (id: number) => call<KeyDto>("POST", `/api/v1/keys/${id}/withdraw`),

  poolStatus: () => call<PoolStatusDto>("GET", "/api/v1/pool"),

  moods: (opts?: CallOptions) =>
    call<{ moods: Array<Mood & { at: string }> }>("GET", "/api/v1/moods?limit=24", undefined, opts),

  logs: (opts?: CallOptions) =>
    call<{ logs: ChatTurn[] }>("GET", "/api/v1/moods/logs?limit=50", undefined, opts),

  /** 清空对话存档（"新的开始"）：身份、钥匙、互助状态都不受影响。 */
  clearLogs: () => call<{ cleared: number }>("DELETE", "/api/v1/chat/history"),

  /** 服务端语音合成（需支持 TTS 的自有 Key，如硅基流动），返回音频 Blob。 */
  tts: async (
    text: string,
    opts: { voice?: string; model?: string; signal?: AbortSignal } = {},
  ): Promise<Blob> => {
    const { signal, ...payload } = opts;
    const res = await fetch(baseUrl() + "/api/v1/tts", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(store.token ? { authorization: `Bearer ${store.token}` } : {}),
      },
      body: JSON.stringify({ text, ...payload }),
      signal,
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { message?: string } | null;
      throw new ApiError("TTS_ERROR", data?.message ?? `语音合成失败（${res.status}）`, res.status);
    }
    return res.blob();
  },

  /** 嵌入预设的公开配置（无任何 Key 字段）。 */
  embedConfig: (id: string) =>
    callPublic<{
      id: string;
      label: string;
      provider: string;
      providerLabel: string;
      model: string;
      greeting: string;
    }>(`/api/v1/embeds/${encodeURIComponent(id)}/config`),

  /** 访客会话：匿名注册并绑定嵌入预设（设备凭证制）。 */
  async embedSession(id: string, deviceId: string): Promise<{
    deviceId: string;
    token: string;
    deviceSecret?: string;
    user: { id: number; nickname: string };
    providerLabel: string;
    greeting: string;
  }> {
    type Session = {
      deviceId: string;
      token: string;
      deviceSecret?: string;
      user: { id: number; nickname: string };
      providerLabel: string;
      greeting: string;
    };
    const attempt = (dev: string) =>
      callPublic<Session>(`/api/v1/embeds/${encodeURIComponent(id)}/session`, {
        deviceId: dev,
        ...(store.deviceSecret ? { deviceSecret: store.deviceSecret } : {}),
      });

    let s: Session;
    try {
      s = await attempt(deviceId);
    } catch (e) {
      // 老访客的设备凭证失效：换新设备重试一次
      if (!(e instanceof ApiError) || e.code !== "DEVICE_AUTH_FAILED") throw e;
      store.deviceSecret = "";
      store.resetDevice();
      s = await attempt(store.deviceId);
    }
    if (s.deviceSecret) store.deviceSecret = s.deviceSecret;
    return s;
  },
};

/** 无鉴权的公开接口（嵌入组件用）。 */
async function callPublic<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(baseUrl() + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as
    | { success: boolean; code: string; message: string | null; data: T }
    | null;
  if (!data) throw new ApiError("NETWORK", "连不上服务器", res.status);
  if (!data.success) throw new ApiError(data.code, data.message ?? "请求失败", res.status);
  return data.data;
}

// ── 流式对话（SSE over fetch）──

export interface StreamHandlers {
  onMeta?: (meta: { provider: string; model: string; source: ChatResultDto["source"] }) => void;
  onDelta: (chunk: string) => void;
  onMood?: (mood: Mood) => void;
  onCare?: (care: CareInfo) => void;
  onDone?: (info: {
    text: string;
    provider: string | null;
    source: ChatResultDto["source"] | null;
    care: CareInfo | null;
    usage: UsageInfo | null;
  }) => void;
  onError?: (err: ApiError) => void;
}

export type TurnMode = "append" | "regenerate" | "edit";

export async function chatStream(
  message: string,
  history: ChatTurn[],
  handlers: StreamHandlers,
  signal?: AbortSignal,
  mode: TurnMode = "append",
  memories?: string[],
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(baseUrl() + "/api/v1/chat/stream", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(store.token ? { authorization: `Bearer ${store.token}` } : {}),
      },
      body: JSON.stringify({
        message,
        history,
        mode,
        ...(memories && memories.length > 0 ? { memories } : {}),
      }),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
    handlers.onError?.(new ApiError("NETWORK", "连不上服务器", 0, { cause: e }));
    return;
  }

  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => null)) as
      | { code?: string; message?: string }
      | null;
    handlers.onError?.(
      new ApiError(data?.code ?? "HTTP_ERROR", data?.message ?? `请求失败（${res.status}）`, res.status),
    );
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  const handle = (event: string, raw: string) => {
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return;
    }
    switch (event) {
      case "meta":
        handlers.onMeta?.(payload as never);
        break;
      case "delta":
        handlers.onDelta((payload as { text: string }).text ?? "");
        break;
      case "mood":
        handlers.onMood?.(payload as Mood);
        break;
      case "care":
        handlers.onCare?.(payload as CareInfo);
        break;
      case "done": {
        const p = payload as {
          text: string;
          provider: string | null;
          source: ChatResultDto["source"] | null;
          care: CareInfo | null;
          usage?: UsageInfo | null;
        };
        handlers.onDone?.({ ...p, usage: p.usage ?? null });
        break;
      }
      case "error": {
        const p = payload as { code: string; message: string };
        handlers.onError?.(new ApiError(p.code, p.message, 500));
        break;
      }
    }
  };

  const processBuffer = (flushAll = false) => {
    let sep: number;
    while ((sep = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, sep);
      buf = buf.slice(sep + 2);
      let event = "";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (event && data) handle(event, data);
    }
    if (flushAll && buf.trim()) {
      let event = "";
      let data = "";
      for (const line of buf.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      buf = "";
      if (event && data) handle(event, data);
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    processBuffer(false);
  }
  // 刷新跨 chunk 的尾部 UTF-8 字节并处理残留事件块
  buf += decoder.decode();
  processBuffer(true);
}
