import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";

/** 尽早加载 .env（不引入 dotenv 依赖：手写 20 行足够）。 */
function loadDotEnv(): void {
  const p = resolve(process.cwd(), ".env");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    const key = m[1]!;
    if (!(key in process.env)) {
      process.env[key] = m[2]!.replace(/^["']|["']$/g, "");
    }
  }
}
loadDotEnv();

export interface ProviderDefault {
  baseUrl: string;
  defaultModel: string;
  label: string;
  /** 支持语音合成的提供商填写（OpenAI 兼容 /audio/speech） */
  ttsModel?: string;
}

const BUILTIN_PROVIDERS: Record<string, ProviderDefault> = {
  deepseek: {
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    label: "DeepSeek",
  },
  openai: {
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    label: "OpenAI",
    ttsModel: "gpt-4o-mini-tts",
  },
  qwen: {
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    label: "通义千问",
  },
  zhipu: {
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4-flash",
    label: "智谱",
  },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.0-flash",
    label: "Gemini",
  },
  orcarouter: {
    baseUrl: "https://api.orcarouter.ai/v1",
    defaultModel: "openai/gpt-4o-mini",
    label: "OrcaRouter",
    ttsModel: "openai/gpt-4o-mini-tts",
  },
  openrouter: {
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "deepseek/deepseek-chat",
    label: "OpenRouter",
  },
  siliconflow: {
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "deepseek-ai/DeepSeek-V3",
    label: "硅基流动",
    ttsModel: "FunAudioLLM/CosyVoice2-0.5B",
  },
  modelscope: {
    baseUrl: "https://api-inference.modelscope.cn/v1",
    defaultModel: "Qwen/Qwen3-32B",
    label: "魔搭免费推理",
  },
};

function loadProviderOverrides(): Record<string, Partial<ProviderDefault>> {
  const raw = process.env.LUMINA_PROVIDERS;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, Partial<ProviderDefault>>;
    return typeof parsed === "object" && parsed ? parsed : {};
  } catch {
    console.warn("[lumina] LUMINA_PROVIDERS 不是合法 JSON，忽略");
    return {};
  }
}

const overrides = loadProviderOverrides();

export const providers: Record<string, ProviderDefault> = Object.fromEntries(
  Object.entries({ ...BUILTIN_PROVIDERS, ...overrides }).map(([id, base]) => [
    id,
    { ...BUILTIN_PROVIDERS[id], ...base } as ProviderDefault,
  ]),
);

export function providerDefault(id: string): ProviderDefault | undefined {
  return providers[id];
}

export const config = {
  port: Number(process.env.PORT ?? 8787),
  /** 监听地址：默认只绑环回，暴露到公网需显式设置 HOST 并自备反向代理/TLS */
  host: process.env.HOST ?? "127.0.0.1",
  /** 反向代理后置时打开：仅此时才信任 x-forwarded-for，否则用 socket 对端地址 */
  trustProxy: /^(1|true|yes)$/i.test(process.env.LUMINA_TRUST_PROXY ?? ""),
  masterKey: process.env.LUMINA_MASTER_KEY ?? "",
  dbPath: process.env.LUMINA_DB_PATH ?? "./data/lumina.db",
  mock: /^(1|true|yes)$/i.test(process.env.LUMINA_MOCK ?? ""),
  corsOrigin: process.env.LUMINA_CORS_ORIGIN || undefined,
  poolDailyLimit: Number(process.env.LUMINA_POOL_DAILY_LIMIT ?? 60),
  /** 嵌入预设管理令牌：设置后开放 POST/GET/DELETE /api/v1/embeds 管理接口 */
  adminToken: process.env.LUMINA_ADMIN_TOKEN || "",
  /** 匿名临时预设：无需任何令牌即可创建，TTL 小时数（0 = 关闭匿名创建） */
  embedTempTtlHours: Number(process.env.LUMINA_EMBED_TEMP_TTL_HOURS ?? 24),
  /** 匿名临时预设同时在场的数量上限 */
  embedTempLimit: Number(process.env.LUMINA_EMBED_TEMP_LIMIT ?? 50),
  /** 自托管者用 ollama/LM Studio 等本地模型时打开（默认严格禁止内网/环回上游） */
  allowPrivateUpstream: /^(1|true|yes)$/i.test(process.env.LUMINA_ALLOW_PRIVATE_UPSTREAM ?? ""),
};

export function ensureDataDir(): void {
  const dir = dirname(resolve(config.dbPath));
  mkdirSync(dir, { recursive: true });
}

/** 明显的占位符片段：出现任意一个都视为未替换的示例值。 */
const WEAK_MARKERS = ["change-me", "changeme", "your-", "example", "placeholder", "todo"];

/** 常见的顺序串（去掉分隔符后逐字比对）。 */
const SEQUENCES = [
  "0123456789",
  "abcdefghijklmnopqrstuvwxyz",
  "abcdefghijklmnopqrstuvwxyz0123456789",
  "0123456789abcdefghijklmnopqrstuvwxyz",
];

/** 最短重复周期（用于识别 abcabcabc… 这类伪随机串）。 */
function shortestPeriod(s: string): number {
  for (let p = 1; p <= Math.min(32, s.length >> 1); p++) {
    if (s.length % p !== 0) continue;
    if (s.slice(p) === s.slice(0, s.length - p)) return p;
  }
  return s.length;
}

/** 是否是单调递增的字符游程（0123… / abcd…）。 */
function isMonotonicRun(s: string): boolean {
  for (let i = 1; i < s.length; i++) {
    if (s.charCodeAt(i) - s.charCodeAt(i - 1) !== 1) return false;
  }
  return s.length > 0;
}

/**
 * 主密钥弱值启发：长度达标不代表安全。
 * 拒绝占位符、字符种类过少（<8 种）、顺序串与短周期重复串。
 */
export function isWeakMasterKey(value: string): boolean {
  const lower = value.toLowerCase();
  if (WEAK_MARKERS.some((m) => lower.includes(m))) return true;
  // 随机 32 字节 base64 的字符种类远超 8；去重后不足 8 种基本只能是弱值
  if (new Set(value).size < 8) return true;

  const compact = lower.replace(/[^a-z0-9]/g, "");
  if (compact.length >= 8) {
    if (isMonotonicRun(compact)) return true;
    // 以 0123456789 / abcdefgh… 开头，或本身就是某个标准序列的前缀
    if (SEQUENCES.some((seq) => compact.startsWith(seq) || seq.startsWith(compact))) return true;
    if (shortestPeriod(compact) <= 16) return true;
  }
  return false;
}

/** 启动自检：主密钥缺失或过于简单时给出可操作的错误信息。 */
export function assertMasterKey(): void {
  if (config.masterKey && config.masterKey.length >= 32 && !isWeakMasterKey(config.masterKey)) {
    return;
  }
  console.error(
    "[lumina] LUMINA_MASTER_KEY 缺失、过短或过于简单（示例值/重复串不能用），服务已停止。\n" +
      "  请用 `openssl rand -base64 32` 生成一个随机主密钥，写入 .env：\n" +
      "  LUMINA_MASTER_KEY=<上面命令输出的随机串>",
  );
  process.exit(1);
}
