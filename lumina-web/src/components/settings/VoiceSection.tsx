import { useEffect, useState } from "react";
import { store } from "../../lib/api.js";
import { listZhVoices, speak, stopSpeaking } from "../../lib/speech.js";
import { Section, Toggle } from "./ui.js";

export default function VoiceSection({ active }: { active: boolean }) {
  const [voiceMode, setVoiceMode] = useState<"browser" | "server">(store.voiceMode);
  const [autoRead, setAutoRead] = useState(store.autoRead);
  const [voiceURI, setVoiceURI] = useState(store.voiceURI);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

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

  return (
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

      {voiceMode === "browser" ? (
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
            onClick={() => speak("我在。今晚的月亮也很好看。", { voiceURI, rate: 0.95 })}
            className="shrink-0 rounded-xl border border-white/15 px-4 py-2.5 text-[12.5px] text-white/70 transition hover:bg-white/10 hover:text-white/90"
          >
            试听
          </button>
        </div>
      ) : (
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
  );
}
