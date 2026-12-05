import { useEffect, useId, useRef, useState } from "react";
import { api, ApiError, type KeyDto, type ProviderDto } from "../../lib/api.js";
import { IconEye, IconEyeOff, IconGive, IconTake, IconTrash, Spinner } from "../icons.js";
import { IconBtn, Section, inputCls, type Act } from "./ui.js";

const FORMAT_HINTS: Record<"openai" | "anthropic" | "gemini", { baseUrl: string; model: string }> = {
  openai: { baseUrl: "https://api.xxx.com/v1（OpenAI 兼容）", model: "模型名" },
  anthropic: { baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5 等" },
  gemini: {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.0-flash 等",
  },
};

interface Props {
  keys: KeyDto[];
  providers: ProviderDto[];
  loading: boolean;
  act: Act;
  /** 数据变更后重新拉取并通知父级（表单提交成功后用） */
  afterChange: () => Promise<void>;
  onToast: (msg: string) => void;
}

export default function KeysSection({ keys, providers, loading, act, afterChange, onToast }: Props) {
  const [adding, setAdding] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);

  // 新增钥匙表单
  const [provider, setProvider] = useState("deepseek");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [format, setFormat] = useState<"openai" | "anthropic" | "gemini">("openai");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [label, setLabel] = useState("");
  const [formErr, setFormErr] = useState("");
  const [busy, setBusy] = useState(false);

  const apiKeyRef = useRef<HTMLInputElement>(null);
  const pillsRef = useRef<HTMLDivElement>(null);
  const formId = useId();
  const baseUrlId = useId();
  const modelId = useId();
  const apiKeyId = useId();
  const labelId = useId();
  const errId = useId();

  // 横向提供商列表渐隐提示回退（当 scrollbar 隐藏且浏览器不支持 scroll-driven animations 时）
  useEffect(() => {
    const scroller = pillsRef.current;
    if (!adding || !scroller || CSS.supports("animation-timeline", "scroll()")) return;
    const first = scroller.firstElementChild;
    const last = scroller.lastElementChild;
    if (!first || !last || first === last) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, intersectionRatio } of entries) {
          scroller.classList.toggle(target === first ? "more-start" : "more-end", intersectionRatio < 1);
        }
      },
      { root: scroller, threshold: 1, rootMargin: "1px" },
    );
    observer.observe(first);
    observer.observe(last);
    return () => {
      observer.disconnect();
      scroller.classList.remove("more-start", "more-end");
    };
  }, [adding, providers.length]);

  function pickProvider(id: string) {
    setProvider(id);
    const def = providers.find((p) => p.id === id);
    setModel(def?.defaultModel ?? "");
    setBaseUrl("");
  }

  async function submitKey() {
    if (busy) return;
    if (!apiKey.trim()) {
      setFormErr("请填写 API Key");
      apiKeyRef.current?.focus();
      return;
    }
    setFormErr("");
    setBusy(true);
    try {
      await api.addKey({
        provider,
        model: model || undefined,
        baseUrl: baseUrl || undefined,
        format: provider === "custom" ? format : undefined,
        apiKey: apiKey.trim(),
        label: label || undefined,
      });
      setApiKey("");
      setShowKey(false);
      setLabel("");
      setAdding(false);
      await afterChange();
      onToast("钥匙已装好，下次对话就会用它。");
    } catch (e) {
      setFormErr(e instanceof ApiError ? e.message : "添加失败");
      apiKeyRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="我的钥匙"
      hint="API Key 用 AES-256-GCM 加密存放，任何接口都不会回传明文。"
      action={
        <button
          type="button"
          onClick={() => setAdding((v) => !v)}
          aria-expanded={adding}
          aria-controls={formId}
          className="shrink-0 whitespace-nowrap rounded-full border border-white/15 px-3 py-1 text-[11.5px] text-white/70 transition hover:bg-white/10 hover:text-white/90"
        >
          {adding ? "收起" : "装子弹"}
        </button>
      }
    >
      {adding && (
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            void submitKey();
          }}
          noValidate
          className="fadein mb-3 flex flex-col gap-2.5 rounded-2xl border border-white/8 bg-white/[0.02] p-3.5"
        >
          <div
            ref={pillsRef}
            className="no-scrollbar lumina-scroll-fade-x flex gap-1.5 overflow-x-auto pb-0.5"
            role="group"
            aria-label="模型提供商"
          >
            {[...providers.map((p) => ({ id: p.id, label: p.label })), { id: "custom", label: "自定义" }].map(
              (p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={provider === p.id}
                  onClick={() => pickProvider(p.id)}
                  className={`shrink-0 snap-start rounded-full px-3 py-1 text-[11.5px] transition ${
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
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="接口协议格式">
                {(["openai", "anthropic", "gemini"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    aria-pressed={format === f}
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
              <div>
                <label htmlFor={baseUrlId} className="sr-only">
                  Base URL
                </label>
                <input
                  id={baseUrlId}
                  name="baseUrl"
                  type="url"
                  inputMode="url"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  enterKeyHint="next"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder={FORMAT_HINTS[format].baseUrl}
                  className={inputCls}
                />
              </div>
            </div>
          )}

          <div>
            <label htmlFor={modelId} className="sr-only">
              模型
            </label>
            <input
              id={modelId}
              name="model"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="next"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={
                provider === "custom" ? `${FORMAT_HINTS[format].model}（必填）` : "模型名（默认已填）"
              }
              className={inputCls}
            />
          </div>

          <div className="relative">
            <label htmlFor={apiKeyId} className="sr-only">
              API Key
            </label>
            <input
              id={apiKeyId}
              ref={apiKeyRef}
              name="apiKey"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                if (formErr) setFormErr("");
              }}
              placeholder="API Key（sk-…）"
              type={showKey ? "text" : "password"}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="done"
              required
              aria-invalid={formErr ? true : undefined}
              aria-describedby={formErr ? errId : undefined}
              className={`${inputCls} pr-10`}
            />
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              aria-pressed={showKey}
              aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
              className="absolute top-1/2 right-1.5 grid min-h-8 min-w-8 -translate-y-1/2 place-items-center rounded-lg text-white/40 transition hover:bg-white/8 hover:text-white/80"
            >
              {showKey ? <IconEyeOff className="h-4 w-4" /> : <IconEye className="h-4 w-4" />}
            </button>
          </div>

          <div>
            <label htmlFor={labelId} className="sr-only">
              备注
            </label>
            <input
              id={labelId}
              name="label"
              enterKeyHint="done"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="备注（可选，如「我的主力号」）"
              className={inputCls}
            />
          </div>

          {formErr && (
            <p id={errId} role="alert" className="text-[11.5px] leading-5 text-rose-300/85">
              {formErr}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="flex min-h-10 items-center justify-center gap-2 rounded-xl bg-white/90 py-2.5 text-[13px] font-medium text-[#0b0d12] transition hover:bg-white disabled:opacity-45"
          >
            {busy && <Spinner className="h-3.5 w-3.5" />}
            {busy ? "正在装入…" : "装入"}
          </button>
        </form>
      )}

      <div className="flex flex-col gap-2">
        {loading && keys.length === 0 && (
          <p className="py-3 text-center text-[12px] text-white/30">正在读取钥匙…</p>
        )}
        {!loading && keys.length === 0 && !adding && (
          <div className="rounded-2xl border border-dashed border-white/12 px-4 py-6 text-center">
            <p className="text-[13px] text-white/45">还没有钥匙</p>
            <p className="pretty-text mt-1 text-[11.5px] leading-5 text-white/30">
              装一把自己的，或开启互助模式借一束光。
            </p>
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="mt-3 rounded-full bg-white/90 px-4 py-1.5 text-[12px] font-medium text-[#0b0d12] transition hover:bg-white"
            >
              装第一把钥匙
            </button>
          </div>
        )}

        {keys.length > 0 && (
          <ul className="flex flex-col gap-2" role="list">
            {keys.map((k) => (
              <li key={k.id} className="rounded-2xl border border-white/8 bg-white/[0.02] px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="truncate text-[13.5px] text-white/85">
                        {providers.find((p) => p.id === k.provider)?.label ?? k.provider}
                      </span>
                      <span className="max-w-[12rem] truncate text-[11px] text-white/32">{k.model}</span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${
                          k.status === "pool" ? "bg-teal-400/15 text-teal-200/90" : "bg-white/8 text-white/45"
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
                    {k.label && <p className="mt-1 truncate text-[11px] text-white/30">{k.label}</p>}
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {k.status === "private" ? (
                      <IconBtn
                        label="捐入互助池"
                        onClick={() => void act(() => api.donateKey(k.id), "已捐入互助池，谢谢你")}
                      >
                        <IconGive className="h-4 w-4" />
                      </IconBtn>
                    ) : (
                      <IconBtn
                        label="从互助池撤回"
                        onClick={() => void act(() => api.withdrawKey(k.id), "已从互助池撤回")}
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
                        type="button"
                        onClick={() => setConfirmId(null)}
                        className="rounded-full px-2.5 py-1 text-[11px] text-white/55 hover:bg-white/8"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmId(null);
                          void act(() => api.deleteKey(k.id), "钥匙已删除");
                        }}
                        className="rounded-full bg-rose-300/90 px-2.5 py-1 text-[11px] font-medium text-[#1a0b0d] hover:bg-rose-300"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
