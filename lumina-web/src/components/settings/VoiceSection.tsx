import { useEffect, useId, useState, type CSSProperties } from "react";
import { store } from "../../lib/api.js";
import { listZhVoices, speak, stopSpeaking } from "../../lib/speech.js";
import { Section, Toggle } from "./ui.js";

export default function VoiceSection({ active }: { active: boolean }) {
  const [voiceMode, setVoiceMode] = useState<"browser" | "server">(store.voiceMode);
  const [autoRead, setAutoRead] = useState(store.autoRead);
  const [voiceURI, setVoiceURI] = useState(store.voiceURI);
  const [voiceRate, setVoiceRate] = useState(store.voiceRate);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const selectId = useId();
  const rateId = useId();
  const autoReadId = useId();

  // 语音列表在 Chrome 里是异步填充的，首次读不到要等 voiceschanged
  useEffect(() => {
    if (!active) return;
    const load = () => {
      const vs = listZhVoices();
      if (vs.length > 0) setVoices(vs);
    };
    load();
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.addEventListener("voiceschanged", load);
    return () => synth.removeEventListener("voiceschanged", load);
  }, [active]);

  const sliderStyle = {
    "--attr-min": 0.7,
    "--attr-max": 1.4,
    "--control-value": voiceRate,
  } as CSSProperties;

  return (
    <Section title="读给我听" hint="让文字有声音。默认走浏览器语音，免费且离线。">
      <div
        role="group"
        aria-label="语音合成方式"
        className="flex gap-1.5 rounded-2xl border border-white/8 bg-white/[0.02] p-1"
      >
        {(
          [
            { id: "browser", label: "浏览器语音" },
            { id: "server", label: "服务端合成" },
          ] as const
        ).map((m) => (
          <button
            key={m.id}
            type="button"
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

      {voiceMode === "browser" ? (
        <div className="mt-2.5 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <label htmlFor={selectId} className="sr-only">
              音色
            </label>
            <select
              id={selectId}
              name="voiceURI"
              value={voiceURI}
              onChange={(e) => {
                setVoiceURI(e.target.value);
                store.voiceURI = e.target.value;
              }}
              className="lumina-select min-w-0 flex-1 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-base text-white/90 outline-none focus:border-teal-200/35 sm:text-[13px]"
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
              type="button"
              onClick={() => speak("我在。今晚的月亮也很好看。", { voiceURI, rate: voiceRate })}
              className="shrink-0 rounded-xl border border-white/15 px-4 py-2.5 text-[12.5px] text-white/70 transition hover:bg-white/10 hover:text-white/90"
            >
              试听
            </button>
          </div>

          <div className="rounded-2xl border border-white/8 bg-white/[0.02] px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={rateId} className="text-[13px] text-white/75">
                朗读语速
              </label>
              <span className="font-mono text-[12px] tabular-nums text-white/55">
                {voiceRate.toFixed(2)}×
              </span>
            </div>
            <input
              id={rateId}
              type="range"
              min={0.7}
              max={1.4}
              step={0.05}
              value={voiceRate}
              aria-valuetext={`${voiceRate.toFixed(2)} 倍速`}
              style={sliderStyle}
              onChange={(e) => {
                const next = Number(e.target.value);
                setVoiceRate(next);
                store.voiceRate = next;
              }}
              className="lumina-slider mt-1.5"
            />
          </div>
        </div>
      ) : (
        <p className="pretty-text mt-2.5 rounded-xl bg-white/[0.02] px-3 py-2.5 text-[11.5px] leading-6 text-white/40">
          走服务端合成，更稳定自然。需要一把支持语音的自有钥匙——硅基流动（CosyVoice2）、OpenAI、
          OrcaRouter 已内置语音模型；只在自有钥匙下可用，不消耗互助池。
        </p>
      )}

      <div className="mt-3 flex items-center justify-between gap-3 rounded-2xl border border-white/8 bg-white/[0.02] px-4 py-3">
        <label htmlFor={autoReadId} className="cursor-pointer text-[13px] text-white/75">
          新回复自动朗读
        </label>
        <Toggle
          id={autoReadId}
          on={autoRead}
          onChange={(v) => {
            setAutoRead(v);
            store.autoRead = v;
            if (!v) stopSpeaking();
          }}
        />
      </div>
    </Section>
  );
}
