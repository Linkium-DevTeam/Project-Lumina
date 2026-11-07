import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  store,
  type KeyDto,
  type PoolStatusDto,
  type ProviderDto,
} from "../lib/api.js";
import { listZhVoices, speak, stopSpeaking } from "../lib/speech.js";
import { useModal } from "../lib/useModal.js";
import { IconGive, IconTake, IconTrash, IconX, Spinner } from "./icons.js";

interface Props {
  open: boolean;
  onClose: () => void;
  onChanged: () => void; // 互助状态变化后通知父级刷新
  onToast: (msg: string) => void;
}

const FORMAT_HINTS: Record<"openai" | "anthropic" | "gemini", { baseUrl: string; model: string }> = {
  openai: { baseUrl: "https://api.xxx.com/v1（OpenAI 兼容）", model: "模型名" },
  anthropic: { baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5 等" },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.0-flash 等",
  },
};

const inputCls =
  "w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[13px] text-white/90 outline-none transition-colors placeholder:text-white/28 focus:border-teal-200/35 focus:bg-white/[0.05]";

export default function Settings({ open, onClose, onChanged, onToast }: Props) {
  const [keys, setKeys] = useState<KeyDto[]>([]);
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [pool, setPool] = useState<PoolStatusDto | null>(null);
  const [server, setServer] = useState(store.server);
  const [serverErr, setServerErr] = useState("");
  const [adding, setAdding] = useState(false);
  const [loading, setLoading] = useState(false);

  // 新增 Key 表单
  const [provider, setProvider] = useState("deepseek");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [format, setFormat] = useState<"openai" | "anthropic" | "gemini">("openai");
  const [apiKey, setApiKey] = useState("");
  const [label, setLabel] = useState("");
  const [formErr, setFormErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);

  // 语音
  const [voiceMode, setVoiceMode] = useState<"browser" | "server">(store.voiceMode);
  const [autoRead, setAutoRead] = useState(store.autoRead);
  const [voiceURI, setVoiceURI] = useState(store.voiceURI);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  const asideRef = useRef<HTMLElement>(null);
  useModal(open, onClose);

  // 打开时把焦点交给抽屉本身（读屏会读标题），而不是直接落到关闭按钮
  useEffect(() => {
    if (open) asideRef.current?.focus();
  }, [open]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [k, p, s] = await Promise.all([api.listKeys(), api.providers(), api.poolStatus()]);
      setKeys(k.keys);
      setProviders(p.providers);
      setPool(s);
    } catch {
      // 抽屉打开时的刷新失败静默处理（离线时仍可看本地设置）
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      refresh();
      loadVoices();
      const synth = window.speechSynthesis;
      if (synth) {
        const onChange = () => loadVoices();
        synth.addEventListener("voiceschanged", onChange);
        return () => synth.removeEventListener("voiceschanged", onChange);
      }
    }
  }, [open, refresh]);

  function loadVoices() {
    const vs = listZhVoices();
    if (vs.length > 0) setVoices(vs);
  }

  function previewVoice(uri: string) {
    speak("我在。今晚的月亮也很好看。", { voiceURI: uri, rate: 0.95 });
  }

  function pickProvider(id: string) {
    setProvider(id);
    const def = providers.find((p) => p.id === id);
    setModel(def?.defaultModel ?? "");
    setBaseUrl("");
  }

  async function submitKey() {
    setFormErr("");
    setBusy(true);
    try {
      await api.addKey({
        provider,
        model: model || undefined,
        baseUrl: baseUrl || undefined,
        format: provider === "custom" ? format : undefined,
        apiKey,
        label: label || undefined,
      });
      setApiKey("");
      setLabel("");
      setAdding(false);
      await refresh();
      onChanged();
      onToast("钥匙已装好，下次对话就会用它。");
    } catch (e) {
      setFormErr(e instanceof ApiError ? e.message : "添加失败");
    } finally {
      setBusy(false);
    }
  }

  async function act(fn: () => Promise<unknown>, okMsg?: string) {
    setFormErr("");
    try {
      await fn();
      await refresh();
      onChanged();
      if (okMsg) onToast(okMsg);
    } catch (e) {
      onToast(e instanceof ApiError ? e.message : "操作失败");
    }
  }

  function saveServer() {
    const raw = server.trim().replace(/\/+$/, "");
    if (raw) {
      try {
        const u = new URL(raw);
        if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("bad");
      } catch {
        setServerErr("请填写完整的 http:// 或 https:// 地址");
        return;
      }
    }
    setServerErr("");
    store.server = raw;
    setServer(raw);
    onChanged();
    onToast(raw ? "服务器地址已保存" : "已恢复为同源服务器");
  }

  return (
    <>
      {open && (
        <div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[2px]" onClick={onClose} />
      )}
      <aside
        ref={asideRef}
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        aria-labelledby="settings-title"
        tabIndex={-1}
        inert={!open}
        className={`fixed top-0 right-0 z-50 flex h-full w-full max-w-md flex-col border-l border-white/10 bg-[#0e1118] shadow-[-24px_0_60px_rgba(0,0,0,.35)] outline-none transition-transform duration-300 ease-out ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <header
          className="flex items-center justify-between border-b border-white/8 px-5 pb-4"
          style={{ paddingTop: "calc(1rem + var(--safe-t))" }}
        >
          <div className="min-w-0">
            <h2 id="settings-title" className="font-serif text-lg text-white/95">
              设置
            </h2>
            <p className="mt-0.5 text-[10.5px] tracking-wide text-white/30">
              枪是你的，子弹也是你的
            </p>
          </div>
          <button
            onClick={onClose}
            className="grid h-9 w-9 place-items-center rounded-full text-white/45 transition hover:bg-white/10 hover:text-white"
            aria-label="关闭设置"
          >
            <IconX className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 pb-safe">
          {/* ── 互助模式 ── */}
          <Section title="互助模式" hint="没子弹的时候，借一束别人的光。">
            <div className="flex items-center justify-between rounded-2xl border border-white/8 bg-white/[0.02] px-4 py-3">
              <div className="min-w-0 pr-3">
                <p className="text-[13.5px] text-white/80">开启互助</p>
                <p className="mt-0.5 text-[11px] leading-5 text-white/38">
                  没有可用钥匙时，用池中他人捐赠的钥匙继续
                </p>
              </div>
              <Toggle
                on={pool?.aidMode ?? false}
                label="互助模式"
                onChange={(v) =>
                  act(async () => {
                    await api.setAidMode(v);
                    onToast(v ? "已开启互助模式" : "已关闭互助模式");
                  })
                }
              />
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <Stat label="池中钥匙" value={pool ? String(pool.poolKeys) : "—"} />
              <Stat
                label="今日已用"
                value={pool ? `${pool.usedToday}/${pool.poolDailyLimit}` : "—"}
                bar={pool ? pool.usedToday / Math.max(1, pool.poolDailyLimit) : 0}
              />
            </div>
          </Section>

          <Divider />

          {/* ── 我的钥匙 ── */}
          <Section
            title="我的钥匙"
            hint="API Key 用 AES-256-GCM 加密存放，任何接口都不会回传明文。"
            action={
              <button
                onClick={() => setAdding((v) => !v)}
                aria-expanded={adding}
                className="shrink-0 whitespace-nowrap rounded-full border border-white/15 px-3 py-1 text-[11.5px] text-white/70 transition hover:bg-white/10 hover:text-white/90"
              >
                {adding ? "收起" : "装子弹"}
              </button>
            }
          >
            {adding && (
              <div className="fadein mb-3 flex flex-col gap-2.5 rounded-2xl border border-white/8 bg-white/[0.02] p-3.5">
                <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5">
                  {[...providers.map((p) => ({ id: p.id, label: p.label })), { id: "custom", label: "自定义" }].map(
                    (p) => (
                      <button
                        key={p.id}
                        onClick={() => pickProvider(p.id)}
                        className={`shrink-0 rounded-full px-3 py-1 text-[11.5px] transition ${
                          provider === p.id
                            ? "bg-white/90 text-[#0b0d12]"
                            : "border border-white/12 text-white/60 hover:bg-white/10"
                        }`}
                      >
                        {p.label}
                      </button>
                    ),
                  )}
                </div>

                {provider === "custom" && (
                  <div className="flex flex-col gap-2.5">
                    <div className="flex flex-wrap gap-1.5">
                      {(["openai", "anthropic", "gemini"] as const).map((f) => (
                        <button
                          key={f}
                          onClick={() => setFormat(f)}
                          className={`rounded-full px-3 py-1 text-[11.5px] transition ${
                            format === f
                              ? "bg-white/90 text-[#0b0d12]"
                              : "border border-white/12 text-white/60 hover:bg-white/10"
                          }`}
                        >
                          {f === "openai" ? "OpenAI 兼容" : f === "anthropic" ? "Anthropic" : "Gemini"}
                        </button>
                      ))}
                    </div>
                    <input
                      value={baseUrl}
                      onChange={(e) => setBaseUrl(e.target.value)}
                      placeholder={FORMAT_HINTS[format].baseUrl}
                      aria-label="Base URL"
                      className={inputCls}
                    />
                  </div>
                )}

                <input
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={
                    provider === "custom" ? `${FORMAT_HINTS[format].model}（必填）` : "模型名（默认已填）"
                  }
                  aria-label="模型"
                  className={inputCls}
                />
                <input
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && submitKey()}
                  placeholder="API Key（sk-…）"
                  type="password"
                  autoComplete="off"
                  aria-label="API Key"
                  className={inputCls}
                />
                <input
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="备注（可选，如「我的主力号」）"
                  aria-label="备注"
                  className={inputCls}
                />
                {formErr && (
                  <p role="alert" className="text-[11.5px] leading-5 text-rose-300/85">
                    {formErr}
                  </p>
                )}
                <button
                  onClick={submitKey}
                  disabled={busy || !apiKey.trim()}
                  className="flex items-center justify-center gap-2 rounded-xl bg-white/90 py-2.5 text-[13px] font-medium text-[#0b0d12] transition hover:bg-white disabled:opacity-35"
                >
                  {busy && <Spinner className="h-3.5 w-3.5" />}
                  {busy ? "正在装入…" : "装入"}
                </button>
              </div>
            )}

            <div className="flex flex-col gap-2">
              {loading && keys.length === 0 && (
                <p className="py-3 text-center text-[12px] text-white/30">正在读取钥匙…</p>
              )}
              {!loading && keys.length === 0 && !adding && (
                <div className="rounded-2xl border border-dashed border-white/12 px-4 py-6 text-center">
                  <p className="text-[13px] text-white/45">还没有钥匙</p>
                  <p className="mt-1 text-[11.5px] leading-5 text-white/30">
                    装一把自己的，或开启互助模式借一束光。
                  </p>
                  <button
                    onClick={() => setAdding(true)}
                    className="mt-3 rounded-full bg-white/90 px-4 py-1.5 text-[12px] font-medium text-[#0b0d12] transition hover:bg-white"
                  >
                    装第一把钥匙
                  </button>
                </div>
              )}

              {keys.map((k) => (
                <div
                  key={k.id}
                  className="rounded-2xl border border-white/8 bg-white/[0.02] px-4 py-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="truncate text-[13.5px] text-white/85">
                          {providers.find((p) => p.id === k.provider)?.label ?? k.provider}
                        </span>
                        <span className="max-w-[12rem] truncate text-[11px] text-white/32">{k.model}</span>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${
                            k.status === "pool"
                              ? "bg-teal-400/15 text-teal-200/90"
                              : "bg-white/8 text-white/45"
                          }`}
                        >
                          {k.status === "pool" ? "池中" : "私有"}
                        </span>
                        {k.provider === "custom" && (
                          <span className="shrink-0 rounded-full bg-white/8 px-2 py-0.5 text-[10px] text-white/45">
                            {k.format === "openai" ? "OAI" : k.format === "anthropic" ? "ANTH" : "GEM"}
                          </span>
                        )}
                      </div>
                      {k.label && (
                        <p className="mt-1 truncate text-[11px] text-white/30">{k.label}</p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      {k.status === "private" ? (
                        <IconBtn
                          label="捐入互助池"
                          onClick={() => act(() => api.donateKey(k.id), "已捐入互助池，谢谢你")}
                        >
                          <IconGive className="h-4 w-4" />
                        </IconBtn>
                      ) : (
                        <IconBtn
                          label="从互助池撤回"
                          onClick={() => act(() => api.withdrawKey(k.id), "已从互助池撤回")}
                        >
                          <IconTake className="h-4 w-4" />
                        </IconBtn>
                      )}
                      <IconBtn
                        label="删除这把钥匙"
                        danger
                        onClick={() => setConfirmId(confirmId === k.id ? null : k.id)}
                      >
                        <IconTrash className="h-4 w-4" />
                      </IconBtn>
                    </div>
                  </div>

                  {confirmId === k.id && (
                    <div className="fadein mt-2.5 flex items-center justify-between gap-3 rounded-xl border border-rose-300/20 bg-rose-300/[0.05] px-3 py-2">
                      <p className="text-[11.5px] leading-5 text-white/55">
                        删除后这把钥匙无法恢复。
                        {k.status === "pool" && "（会先从池中撤回）"}
                      </p>
                      <div className="flex shrink-0 gap-1.5">
                        <button
                          onClick={() => setConfirmId(null)}
                          className="rounded-full px-2.5 py-1 text-[11px] text-white/55 hover:bg-white/8"
                        >
                          取消
                        </button>
                        <button
                          onClick={() => {
                            setConfirmId(null);
                            act(() => api.deleteKey(k.id), "钥匙已删除");
                          }}
                          className="rounded-full bg-rose-300/90 px-2.5 py-1 text-[11px] font-medium text-[#1a0b0d] hover:bg-rose-300"
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Section>

          <Divider />

          {/* ── 语音 ── */}
          <Section title="读给我听" hint="让文字有声音。默认走浏览器语音，免费且离线。">
            <div className="flex gap-1.5 rounded-2xl border border-white/8 bg-white/[0.02] p-1">
              {(
                [
                  { id: "browser", label: "浏览器语音" },
                  { id: "server", label: "服务端合成" },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  onClick={() => {
                    setVoiceMode(m.id);
                    store.voiceMode = m.id;
                    stopSpeaking();
                  }}
                  aria-pressed={voiceMode === m.id}
                  className={`flex-1 rounded-xl px-3 py-2 text-[12px] transition ${
                    voiceMode === m.id
                      ? "bg-white/90 text-[#0b0d12]"
                      : "text-white/55 hover:bg-white/8 hover:text-white/80"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {voiceMode === "browser" && (
              <div className="mt-2.5 flex items-center gap-2">
                <select
                  value={voiceURI}
                  onChange={(e) => {
                    setVoiceURI(e.target.value);
                    store.voiceURI = e.target.value;
                  }}
                  aria-label="音色"
                  className="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-[13px] text-white/90 outline-none focus:border-teal-200/35"
                >
                  <option value="">默认音色</option>
                  {voices.map((v) => (
                    <option key={v.voiceURI} value={v.voiceURI}>
                      {v.name}
                      {v.localService ? "（本地）" : ""}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => previewVoice(voiceURI)}
                  className="shrink-0 rounded-xl border border-white/15 px-4 py-2.5 text-[12.5px] text-white/70 transition hover:bg-white/10 hover:text-white/90"
                >
                  试听
                </button>
              </div>
            )}
            {voiceMode === "server" && (
              <p className="mt-2.5 rounded-xl bg-white/[0.02] px-3 py-2.5 text-[11.5px] leading-6 text-white/40">
                走服务端合成，更稳定自然。需要一把支持语音的自有钥匙——硅基流动（CosyVoice2）、OpenAI、
                OrcaRouter 已内置语音模型；只在自有钥匙下可用，不消耗互助池。
              </p>
            )}

            <div className="mt-3 flex items-center justify-between rounded-2xl border border-white/8 bg-white/[0.02] px-4 py-3">
              <span className="text-[13px] text-white/75">新回复自动朗读</span>
              <Toggle
                on={autoRead}
                label="新回复自动朗读"
                onChange={(v) => {
                  setAutoRead(v);
                  store.autoRead = v;
                  if (!v) stopSpeaking();
                }}
              />
            </div>
          </Section>

          <Divider />

          {/* ── 连接 ── */}
          <Section title="服务器" hint="默认连接当前部署的同源服务，也可以指向任何自托管的 Lumina。">
            <div className="flex gap-2">
              <input
                value={server}
                onChange={(e) => {
                  setServer(e.target.value);
                  setServerErr("");
                }}
                onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && saveServer()}
                placeholder="https://你的域名（留空 = 同源）"
                inputMode="url"
                aria-label="服务器地址"
                aria-invalid={!!serverErr}
                className={inputCls}
              />
              <button
                onClick={saveServer}
                className="shrink-0 rounded-xl border border-white/15 px-4 text-[12.5px] text-white/75 transition hover:bg-white/10 hover:text-white/90"
              >
                保存
              </button>
            </div>
            {serverErr && (
              <p role="alert" className="mt-1.5 text-[11.5px] text-rose-300/85">
                {serverErr}
              </p>
            )}
          </Section>

          <Divider />

          {/* ── 关于 ── */}
          <section className="pb-2">
            <h3 className="text-[10.5px] tracking-[0.22em] text-white/25">关于</h3>
            <p className="mt-2 font-serif text-[13px] leading-6 text-white/45 italic">
              “万物皆有裂痕，那是光照进来的地方。”
            </p>
            <p className="mt-2 text-[11px] leading-5 text-white/28">
              Lumina v2.0 · Apache-2.0 开源。客户端（枪）免费，钥匙（子弹）自备，数据自持。
              它不是医疗设备，不能替代诊断与治疗。
            </p>
          </section>
        </div>
      </aside>
    </>
  );
}

function Section({
  title,
  hint,
  action,
  children,
}: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-[14.5px] font-medium text-white/90">{title}</h3>
          {hint && <p className="mt-1 text-[11.5px] leading-5 text-white/45">{hint}</p>}
        </div>
        {action}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Stat({ label, value, bar = 0 }: { label: string; value: string; bar?: number }) {
  return (
    <div className="rounded-xl border border-white/8 bg-white/[0.02] px-3 py-2.5">
      <div className="font-serif text-[15px] text-white/85">{value}</div>
      <div className="mt-0.5 text-[10.5px] text-white/35">{label}</div>
      {bar > 0 && (
        <div className="mt-2 h-0.5 overflow-hidden rounded-full bg-white/8">
          <div
            className="h-full rounded-full bg-teal-300/70 transition-all duration-500"
            style={{ width: `${Math.min(100, bar * 100)}%` }}
          />
        </div>
      )}
    </div>
  );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
        on ? "bg-teal-300/80" : "bg-white/15"
      }`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all duration-200 ${
          on ? "left-[22px]" : "left-0.5"
        }`}
      />
    </button>
  );
}

function IconBtn({
  children,
  label,
  danger = false,
  onClick,
}: {
  children: React.ReactNode;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`grid h-9 w-9 place-items-center rounded-full transition ${
        danger
          ? "text-white/35 hover:bg-rose-300/12 hover:text-rose-200/90"
          : "text-white/40 hover:bg-white/8 hover:text-white/85"
      }`}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <hr className="my-5 border-white/6" />;
}
