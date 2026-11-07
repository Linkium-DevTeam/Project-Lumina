import { useState } from "react";
import { api, ApiError, type KeyDto, type ProviderDto } from "../../lib/api.js";
import { IconGive, IconTake, IconTrash, Spinner } from "../icons.js";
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
  const [label, setLabel] = useState("");
  const [formErr, setFormErr] = useState("");
  const [busy, setBusy] = useState(false);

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
      await afterChange();
      onToast("钥匙已装好，下次对话就会用它。");
    } catch (e) {
      setFormErr(e instanceof ApiError ? e.message : "添加失败");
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
          <div key={k.id} className="rounded-2xl border border-white/8 bg-white/[0.02] px-4 py-3">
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
  );
}
