import { useCallback, useEffect, useRef, useState } from "react";
import SoulSphere from "../soul/SoulSphere.js";
import type { OrbState } from "../soul/orb.js";
import ChatView from "../components/ChatView.js";
import { api, store, type CareInfo, type ChatTurn, type Mood } from "../lib/api.js";
import { speak, stopSpeaking, type SpeakHandle } from "../lib/speech.js";
import { cssFor } from "../soul/palette.js";

interface EmbedConfig {
  id: string;
  provider: string;
  providerLabel: string;
  model: string;
  greeting: string;
}

/** 读取宿主页传来的查询参数。 */
function queryParams(): { config: string; origin: string; isPopup: boolean } {
  const q = new URLSearchParams(location.search);
  return {
    config: q.get("config") ?? "",
    origin: q.get("origin") ?? "",
    isPopup: q.get("mode") === "popup",
  };
}

/** 通知宿主加载器调整 iframe 尺寸（收起 = 气泡，展开 = 面板）。 */
function notifyResize(open: boolean): void {
  const { origin } = queryParams();
  if (origin && window.parent !== window) {
    window.parent.postMessage({ type: "lumina:resize", open }, origin);
  }
}

export default function EmbedApp() {
  const [booted, setBooted] = useState(false);
  const [failed, setFailed] = useState("");
  const [preset, setPreset] = useState<EmbedConfig | null>(null);
  const [open, setOpen] = useState(() => queryParams().isPopup); // popup 直接满窗展开
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [mood, setMood] = useState<Mood | null>(null);
  const [orbState, setOrbState] = useState<OrbState>("idle");
  const [streamCare, setStreamCare] = useState<CareInfo | null>(null);
  const [speakingIndex, setSpeakingIndex] = useState<number | null>(null);
  const [unread, setUnread] = useState(false);
  const speechHandleRef = useRef<SpeakHandle | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const pendingAutoReadRef = useRef<string | null>(null);
  const isPopup = queryParams().isPopup;

  const toggle = useCallback(
    (next?: boolean) => {
      if (isPopup) {
        // 弹窗模式的"收起"就是关闭窗口（脚本打开的窗口可直接关闭）
        window.close();
        return;
      }
      const value = next ?? !open;
      setOpen(value);
      // 打开面板即视为已读
      if (value) setUnread(false);
    },
    [isPopup, open],
  );

  // 展开/收起 → 通知宿主加载器调整 iframe 尺寸；收起时停掉朗读
  useEffect(() => {
    notifyResize(open);
    if (!open) {
      stopSpeaking();
      speechHandleRef.current?.stop();
    }
  }, [open]);

  // ── 启动：拉取预设公开配置 → 建访客会话 → 恢复历史 ──
  useEffect(() => {
    (async () => {
      const { config: configId } = queryParams();
      if (!configId) {
        setFailed("缺少 config 参数");
        return;
      }
      try {
        const conf = await api.embedConfig(configId);
        setPreset(conf);

        // 访客身份：localStorage 在 iframe 中按宿主站点分区，天然按站点隔离
        let token = store.token;
        let ok = false;
        if (token) {
          try {
            await api.me();
            ok = true;
          } catch {
            ok = false;
          }
        }
        if (!ok) {
          const s = await api.embedSession(configId, store.deviceId);
          store.token = s.token;
        }

        const [logs, moods] = await Promise.all([api.logs(), api.moods()]);
        setTurns(logs.logs);
        const last = moods.moods.at(-1);
        if (last) setMood({ emotion: last.emotion, intensity: last.intensity });
        setBooted(true);
      } catch (e) {
        setFailed(e instanceof Error ? e.message : "连接失败");
      }
    })();
  }, []);

  // ── 语音 ──
  const settleSpeak = useCallback(() => {
    setSpeakingIndex(null);
    setOrbState((s) => (s === "speaking" ? "idle" : s));
  }, []);

  const startSpeak = useCallback(
    (text: string, index: number) => {
      stopSpeaking();
      speechHandleRef.current?.stop();
      audioRef.current?.pause();
      setSpeakingIndex(index);
      setOrbState("speaking");
      speechHandleRef.current = speak(text, {
        voiceURI: store.voiceURI || undefined,
        onBoundary: () => undefined,
        onEnd: settleSpeak,
      });
    },
    [settleSpeak],
  );

  const onSpeak = useCallback(
    (text: string, index: number | null) => {
      if (index === null) {
        stopSpeaking();
        setSpeakingIndex(null);
        setOrbState((s) => (s === "speaking" ? "idle" : s));
        return;
      }
      startSpeak(text, index);
    },
    [startSpeak],
  );

  // ── 对话回调（与主站同构）──
  const onUserTurn = useCallback((content: string) => {
    setStreamCare(null);
    setTurns((ts) => [...ts, { role: "user", content }]);
  }, []);

  const onAssistantDelta = useCallback((_chunk: string, full: string) => {
    setTurns((ts) => {
      const lastTs = ts.at(-1);
      if (lastTs?.role === "assistant") {
        return [...ts.slice(0, -1), { role: "assistant", content: full }];
      }
      return [...ts, { role: "assistant", content: full }];
    });
  }, []);

  const onAssistantMood = useCallback((m: Mood | null) => {
    if (!m) return;
    setMood(m);
  }, []);

  const onAssistantCare = useCallback((c: CareInfo | null) => {
    setStreamCare(c);
  }, []);

  const onAssistantDone = useCallback((finalText: string, _source: string | null, care: CareInfo | null) => {
    setTurns((ts) => {
      const lastTs = ts.at(-1);
      if (lastTs?.role === "assistant") {
        return [...ts.slice(0, -1), { role: "assistant", content: finalText, care }];
      }
      return ts;
    });
    // 与主站对齐：无论是否带 care，流式卡都要清掉（卡片已落库随消息展示）
    setStreamCare(null);
    if (!open) setUnread(true);
    if (store.autoRead) pendingAutoReadRef.current = finalText;
  }, [open]);

  const onError = useCallback((msg: string) => {
    if (open) console.warn("[lumina]", msg);
  }, [open]);

  /** 与主站同构：重新生成前撤掉旧回复，编辑上一条则替换文本 */
  const onRegenerateStart = useCallback(() => {
    setStreamCare(null);
    stopSpeaking();
    speechHandleRef.current?.stop();
    setSpeakingIndex(null);
    setTurns((ts) => {
      const next = [...ts];
      while (next.length > 0 && next[next.length - 1]!.role === "assistant") next.pop();
      return next;
    });
  }, []);

  const onEditLastUser = useCallback((text: string) => {
    setStreamCare(null);
    stopSpeaking();
    speechHandleRef.current?.stop();
    setSpeakingIndex(null);
    setTurns((ts) => {
      let i = ts.length - 1;
      while (i >= 0 && ts[i]!.role === "assistant") i--;
      if (i < 0) return ts;
      const next = ts.slice(0, i);
      next.push({ role: "user", content: text });
      return next;
    });
  }, []);

  // 自动朗读（与主站一致的防循环校验）
  useEffect(() => {
    const pending = pendingAutoReadRef.current;
    if (!pending) return;
    const last = turns.at(-1);
    if (last?.role === "assistant" && last.content === pending) {
      pendingAutoReadRef.current = null;
      if (open) startSpeak(last.content, turns.length - 1);
    }
  }, [turns, open, startSpeak]);

  // ── 收起态：气泡（iframe 已是深色圆形卡片，这里只画光球）──
  if (!open) {
    return (
      <button
        onClick={() => toggle(true)}
        title="和微光说说话"
        aria-label={unread && booted ? "微光有新消息" : "打开微光"}
        className="relative grid h-[88px] w-[88px] place-items-center rounded-full"
      >
        <div
          className="absolute inset-4 rounded-full opacity-45"
          style={{
            background: `radial-gradient(circle, ${cssFor(mood)} 0%, transparent 70%)`,
            filter: "blur(8px)",
          }}
        />
        <div
          className="relative h-[52px] w-[52px] rounded-full transition-transform duration-500 hover:scale-105"
          style={{
            background: `radial-gradient(circle at 40% 36%, rgba(255,255,255,.9) 0%, ${cssFor(
              mood,
            )} 38%, rgba(11,13,18,.95) 82%)`,
            boxShadow: `0 0 26px ${cssFor(mood)}66`,
            animation: "orb-breathe 5.2s ease-in-out infinite",
          }}
        />
        <style>{`@keyframes orb-breathe { 0%,100% { transform: scale(.94) } 50% { transform: scale(1.06) } }`}</style>
        {unread && booted && (
          <span className="absolute right-3.5 top-3.5 h-3 w-3 rounded-full bg-amber-300 shadow-[0_0_8px_rgba(252,211,77,.9)]" />
        )}
      </button>
    );
  }

  // ── 展开态：面板 ──
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#0b0d12]/95 shadow-[0_12px_48px_rgba(0,0,0,.55)] backdrop-blur">
      {/* 顶栏 */}
      <header className="flex items-center justify-between border-b border-white/8 px-4 py-3">
        <div className="flex items-baseline gap-2">
          <span className="font-serif text-[14px] tracking-[0.2em] text-white/85">微光</span>
          {preset && (
            <span className="text-[10px] tracking-wide text-white/30">{preset.providerLabel}</span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => toggle(false)}
            aria-label="收起微光"
            className="grid h-8 w-8 place-items-center rounded-full text-white/45 transition hover:bg-white/10 hover:text-white"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current stroke-2">
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      {/* 主体 */}
      {failed ? (
        <div className="flex flex-1 items-center justify-center px-6 text-center text-[13px] leading-6 text-white/40">
          {failed}
        </div>
      ) : !booted ? (
        <div className="flex flex-1 items-center justify-center text-[13px] text-white/30">
          正在点亮…
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="relative flex flex-col items-center pt-1 pb-2">
            <SoulSphere mood={mood} state={orbState} className="h-24 w-24" />
          </div>
          {turns.length === 0 && preset?.greeting && (
            <div className="px-5 pb-1">
              <div className="rise max-w-[92%] rounded-2xl border border-white/8 bg-white/[0.04] px-4 py-3 text-[13.5px] leading-6 text-white/75">
                {preset.greeting}
              </div>
            </div>
          )}
          <ChatView
            turns={turns}
            care={streamCare}
            speakingIndex={speakingIndex}
            onSpeak={onSpeak}
            onUserTurn={onUserTurn}
            onAssistantDelta={onAssistantDelta}
            onAssistantMood={onAssistantMood}
            onAssistantCare={onAssistantCare}
            onAssistantDone={onAssistantDone}
            onRegenerateStart={onRegenerateStart}
            onEditLastUser={onEditLastUser}
            onStateChange={setOrbState}
            onError={onError}
          />
        </div>
      )}
    </div>
  );
}
