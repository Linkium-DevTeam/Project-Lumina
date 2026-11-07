import { useCallback, useEffect, useRef, useState } from "react";
import SoulSphere from "./soul/SoulSphere.js";
import ChatView from "./components/ChatView.js";
import MoodStrip from "./components/MoodStrip.js";
import Hotlines from "./components/Hotlines.js";
import Onboarding from "./components/Onboarding.js";
import Settings from "./components/Settings.js";
import Toast from "./components/Toast.js";
import ConfirmDialog from "./components/ConfirmDialog.js";
import { IconGear, IconPhone, IconPlus } from "./components/icons.js";
import { api, isAuthError, store } from "./lib/api.js";
import { useChatThread } from "./lib/useChatThread.js";

/** 按当地时间打招呼——深夜不说"早上好"。 */
function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return "夜还很深";
  if (h < 11) return "早上好";
  if (h < 14) return "中午好";
  if (h < 18) return "下午好";
  if (h < 23) return "晚上好";
  return "夜安";
}

export default function App() {
  // booting：有本地身份时先静默校验，避免"引导页闪一下又跳走"
  const [phase, setPhase] = useState<"booting" | "ready" | "onboarding">(
    store.token ? "booting" : "onboarding",
  );
  const [nickname, setNickname] = useState(store.nickname);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [hotlinesOpen, setHotlinesOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [confirmNew, setConfirmNew] = useState(false);
  const [clearing, setClearing] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const orbApiRef = useRef<{ pulse: () => void } | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 4200);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    },
    [],
  );

  // 对话状态机与语音（与嵌入件共用同一份实现，差异只在 options）
  const {
    turns,
    mood,
    marks,
    care,
    orbState,
    speakingIndex,
    setTurns,
    setMarks,
    setMood,
    stopAll,
    resetThread,
    handlers,
  } = useChatThread({
    serverTts: true,
    trackMarks: true,
    onSpeakBoundary: () => orbApiRef.current?.pulse(),
    onPoolSource: () => showToast("这束光来自互助池——某位陌生人捐赠的钥匙。"),
    onError: showToast,
  });

  // ── 启动：校验本地 token，恢复会话与心情轨迹 ──
  useEffect(() => {
    if (!store.token) return;
    let alive = true;

    // 兜底：网络极慢时不要让人盯着占位页，最多等 8 秒就先进界面
    const slowTimer = setTimeout(() => {
      if (!alive) return;
      setPhase("ready");
      showToast("连接有点慢，已先进入界面");
    }, 8000);

    (async () => {
      try {
        const me = await api.me();
        if (!alive) return;
        setNickname(me.user.nickname);
        const [logs, moods] = await Promise.all([api.logs(), api.moods()]);
        if (!alive) return;
        setTurns(logs.logs);
        setMarks(moods.moods);
        const last = moods.moods.at(-1);
        if (last) setMood({ emotion: last.emotion, intensity: last.intensity });
        setPhase("ready");
      } catch (e) {
        if (!alive) return;
        if (isAuthError(e)) {
          // 只有身份失效才登出；网络错误保留 token，避免离线时把用户踢回引导页
          store.clear();
          setPhase("onboarding");
        } else {
          console.warn("[lumina] 启动校验失败，保留本地身份", e);
          // 离线也要能进主界面（只是暂时没有历史）
          setPhase("ready");
          showToast("服务暂时不可达，稍后可刷新重试");
        }
      } finally {
        clearTimeout(slowTimer);
      }
    })();

    return () => {
      alive = false;
      clearTimeout(slowTimer);
    };
  }, [showToast, setTurns, setMarks, setMood]);

  const onReady = useCallback((name: string) => {
    setNickname(name);
    setPhase("ready");
  }, []);

  const refreshMoods = useCallback(() => {
    api.moods().then((m) => setMarks(m.moods)).catch(() => {});
  }, [setMarks]);

  // ── 新的开始 ──
  const startNewChat = useCallback(async () => {
    setClearing(true);
    try {
      await api.clearLogs();
      resetThread();
      setConfirmNew(false);
      stopAll();
      showToast("已经翻到新的一页。想说点什么都可以。");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "清空失败，稍后再试");
    } finally {
      setClearing(false);
    }
  }, [showToast, stopAll, resetThread]);

  // ── 启动占位：不留白屏，也不闪引导页 ──
  if (phase === "booting") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-6">
        <SoulSphere mood={null} state="idle" className="h-36 w-36" />
        <p className="fadein text-[12px] tracking-[0.2em] text-white/35">正在点亮…</p>
      </div>
    );
  }

  if (phase === "onboarding") {
    return (
      <div className="relative h-full">
        <Onboarding onReady={onReady} />
      </div>
    );
  }

  return (
    <div className="relative flex h-full flex-col">
      {/* 顶栏 */}
      <header className="flex items-center justify-between px-4 pt-[calc(0.75rem+var(--safe-t))] sm:px-5">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="font-serif text-[15px] tracking-[0.2em] text-white/85">微光</span>
          <span className="text-[9.5px] tracking-[0.3em] text-white/25">LUMINA</span>
          {nickname && (
            <span className="ml-1 hidden truncate text-[11.5px] text-white/35 sm:inline">
              {greeting()}，{nickname}
            </span>
          )}
        </div>
        <div className="flex items-center gap-0.5">
          <HeaderBtn label="新的开始" onClick={() => (turns.length ? setConfirmNew(true) : startNewChat())}>
            <IconPlus className="h-[17px] w-[17px]" />
          </HeaderBtn>
          <HeaderBtn label="需要帮助" onClick={() => setHotlinesOpen(true)}>
            <IconPhone className="h-[17px] w-[17px]" />
          </HeaderBtn>
          <HeaderBtn label="设置" onClick={() => setSettingsOpen(true)}>
            <IconGear className="h-[17px] w-[17px]" />
          </HeaderBtn>
        </div>
      </header>

      {/* 光球 + 心情条纹 */}
      <div className="relative flex shrink-0 flex-col items-center pt-1 pb-2">
        <SoulSphere
          mood={mood}
          state={orbState}
          className="h-[clamp(6.5rem,18vh,11rem)] w-[clamp(6.5rem,18vh,11rem)]"
          exposeApi={(a) => {
            orbApiRef.current = a;
          }}
        />
        <div className="mt-0.5">
          <MoodStrip moods={marks} />
        </div>
      </div>

      {/* 对话 */}
      <ChatView
        turns={turns}
        care={care}
        speakingIndex={speakingIndex}
        onSpeak={handlers.onSpeak}
        onUserTurn={handlers.onUserTurn}
        onAssistantDelta={handlers.onAssistantDelta}
        onAssistantMood={handlers.onAssistantMood}
        onAssistantCare={handlers.onAssistantCare}
        onAssistantDone={handlers.onAssistantDone}
        onRegenerateStart={handlers.onRegenerateStart}
        onEditLastUser={handlers.onEditLastUser}
        onStateChange={handlers.onStateChange}
        onError={handlers.onError}
      />

      <Toast message={toast} onClose={() => setToast("")} />

      <Settings
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onChanged={refreshMoods}
        onToast={showToast}
      />
      {hotlinesOpen && <Hotlines onClose={() => setHotlinesOpen(false)} />}

      <ConfirmDialog
        open={confirmNew}
        title="开始新的一页？"
        body="这段对话的存档和心情轨迹会被清空，清空后无法恢复。你的钥匙和互助设置不受影响。"
        confirmLabel="清空并重新开始"
        tone="danger"
        busy={clearing}
        onConfirm={startNewChat}
        onClose={() => setConfirmNew(false)}
      />
    </div>
  );
}

function HeaderBtn({
  label,
  children,
  onClick,
}: {
  label: string;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      title={label}
      aria-label={label}
      onClick={onClick}
      className="grid h-10 w-10 place-items-center rounded-full text-white/45 transition hover:bg-white/8 hover:text-white/85 sm:h-9 sm:w-9"
    >
      {children}
    </button>
  );
}
