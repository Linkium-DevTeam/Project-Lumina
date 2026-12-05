import { useCallback, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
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
  const [toast, setToast] = useState<{ msg: string; seq: number }>({ msg: "", seq: 0 });
  const [confirmNew, setConfirmNew] = useState(false);
  const [clearing, setClearing] = useState(false);
  const orbApiRef = useRef<{ pulse: () => void } | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const settingsId = useId();

  const transitionPhase = useCallback((nextPhase: "booting" | "ready" | "onboarding") => {
    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => { finished: Promise<void> };
    };
    const focusReadyMain = () => {
      if (nextPhase === "ready") {
        mainRef.current?.focus({ preventScroll: true });
      }
    };
    if (!doc.startViewTransition) {
      setPhase(nextPhase);
      if (nextPhase === "ready") {
        requestAnimationFrame(focusReadyMain);
      }
      return;
    }
    const transition = doc.startViewTransition(() => {
      flushSync(() => setPhase(nextPhase));
    });
    void transition.finished.finally(focusReadyMain);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast((prev) => ({ msg, seq: prev.seq + 1 }));
  }, []);

  const clearToast = useCallback(() => {
    setToast((prev) => ({ msg: "", seq: prev.seq }));
  }, []);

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
    const ac = new AbortController();
    const signal =
      "timeout" in AbortSignal && "any" in AbortSignal
        ? AbortSignal.any([ac.signal, AbortSignal.timeout(10_000)])
        : ac.signal;

    // 兜底：网络极慢时不要让人盯着占位页，最多等 8 秒就先进界面
    const slowTimer = setTimeout(() => {
      if (!alive) return;
      transitionPhase("ready");
      showToast("连接有点慢，已先进入界面");
    }, 8000);

    (async () => {
      try {
        const me = await api.me({ signal });
        if (!alive) return;
        setNickname(me.user.nickname);
        const [logs, moods] = await Promise.all([api.logs({ signal }), api.moods({ signal })]);
        if (!alive) return;
        setTurns(logs.logs);
        setMarks(moods.moods);
        const last = moods.moods.at(-1);
        if (last) setMood({ emotion: last.emotion, intensity: last.intensity });
        transitionPhase("ready");
      } catch (e) {
        if (!alive) return;
        if (isAuthError(e)) {
          // 只有身份失效才登出；网络错误保留 token，避免离线时把用户踢回引导页
          store.clear();
          transitionPhase("onboarding");
        } else if (e instanceof DOMException && e.name === "TimeoutError") {
          transitionPhase("ready");
          showToast("连接超时，已先进入界面");
        } else {
          console.warn("[lumina] 启动校验失败，保留本地身份", e);
          // 离线也要能进主界面（只是暂时没有历史）
          transitionPhase("ready");
          showToast("服务暂时不可达，稍后可刷新重试");
        }
      } finally {
        clearTimeout(slowTimer);
      }
    })();

    return () => {
      alive = false;
      ac.abort();
      clearTimeout(slowTimer);
    };
  }, [showToast, setTurns, setMarks, setMood, transitionPhase]);

  const onReady = useCallback(
    (name: string) => {
      setNickname(name);
      transitionPhase("ready");
    },
    [transitionPhase],
  );

  const refreshMoods = useCallback(() => {
    api.moods({ priority: "low" }).then((m) => setMarks(m.moods)).catch(() => {});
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
      <main className="flex h-full flex-col items-center justify-center gap-6">
        <h1 className="sr-only">微光 Lumina</h1>
        <SoulSphere mood={null} state="idle" className="h-36 w-36" />
        <p role="status" className="fadein text-[12px] tracking-[0.2em] text-white/35">
          正在点亮…
        </p>
      </main>
    );
  }

  if (phase === "onboarding") {
    return (
      <div className="relative h-full">
        <Onboarding onReady={onReady} />
      </div>
    );
  }

  const anyModalOpen = settingsOpen || hotlinesOpen || confirmNew;

  return (
    <div className="relative flex h-full flex-col">
      {/* 顶栏 */}
      <header className="flex items-center justify-between pl-[max(1rem,var(--safe-l))] pr-[max(1rem,var(--safe-r))] pt-[calc(0.75rem+var(--safe-t))] sm:pl-[max(1.25rem,var(--safe-l))] sm:pr-[max(1.25rem,var(--safe-r))]">
        <div className="flex min-w-0 items-baseline gap-2">
          <h1 className="flex items-baseline gap-2">
            <span className="font-serif text-[15px] tracking-[0.2em] text-white/85">微光</span>
            <span lang="en" className="text-[9.5px] tracking-[0.3em] text-white/25">
              LUMINA
            </span>
          </h1>
          {nickname && (
            <span className="ml-1 hidden truncate text-[11.5px] text-white/35 sm:inline">
              {greeting()}，{nickname}
            </span>
          )}
        </div>
        <div className="flex items-center gap-0.5">
          <HeaderBtn label="新的开始" onClick={() => (turns.length ? setConfirmNew(true) : void startNewChat())}>
            <IconPlus className="h-[17px] w-[17px]" />
          </HeaderBtn>
          <HeaderBtn label="需要帮助" onClick={() => setHotlinesOpen(true)}>
            <IconPhone className="h-[17px] w-[17px]" />
          </HeaderBtn>
          <HeaderBtn
            label="设置"
            ariaExpanded={settingsOpen}
            ariaControls={settingsId}
            onClick={() => setSettingsOpen(true)}
          >
            <IconGear className="h-[17px] w-[17px]" />
          </HeaderBtn>
        </div>
      </header>

      {/* 主体：光球 + 心情条纹 + 对话 */}
      <main ref={mainRef} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        <div className="relative flex shrink-0 flex-col items-center pt-1 pb-2">
          <SoulSphere
            mood={mood}
            state={orbState}
            className={`transition-[width,height] duration-500 ease-out ${
              turns.length > 0
                ? "h-[clamp(5rem,13.5vh,8.25rem)] w-[clamp(5rem,13.5vh,8.25rem)]"
                : "h-[clamp(6.8rem,19vh,11rem)] w-[clamp(6.8rem,19vh,11rem)]"
            }`}
            exposeApi={(a) => {
              orbApiRef.current = a;
            }}
          />
          <div className="mt-0.5">
            <MoodStrip moods={marks} />
          </div>
        </div>

        <ChatView
          turns={turns}
          care={care}
          speakingIndex={speakingIndex}
          includeMemories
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
      </main>

      <Toast message={toast.msg} seq={toast.seq} suppressed={anyModalOpen} onClose={clearToast} />

      <Settings
        id={settingsId}
        open={settingsOpen}
        turns={turns}
        moods={marks}
        nickname={nickname}
        onClose={() => setSettingsOpen(false)}
        onChanged={refreshMoods}
      />

      <Hotlines open={hotlinesOpen} onClose={() => setHotlinesOpen(false)} />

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
  ariaExpanded,
  ariaControls,
  children,
  onClick,
}: {
  label: string;
  ariaExpanded?: boolean;
  ariaControls?: string;
  children: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
      onClick={onClick}
      className="grid min-h-10 min-w-10 place-items-center rounded-full text-white/45 transition hover:bg-white/8 hover:text-white/85 sm:min-h-9 sm:min-w-9"
    >
      {children}
    </button>
  );
}
