import { useCallback, useEffect, useState } from "react";
import SoulSphere from "../soul/SoulSphere.js";
import ChatView from "../components/ChatView.js";
import { api, store } from "../lib/api.js";
import { useChatThread } from "../lib/useChatThread.js";
import { parseTrustedHttpOrigin } from "../lib/webPlatform.js";
import { cssFor } from "../soul/palette.js";

interface EmbedConfig {
  id: string;
  provider: string;
  providerLabel: string;
  model: string;
  greeting: string;
}

/** 读取宿主页传来的查询参数，并用 Origin/URL 校验宿主 origin。 */
function queryParams(): { config: string; origin: string | null; isPopup: boolean } {
  const q = new URLSearchParams(location.search);
  return {
    config: q.get("config") ?? "",
    origin: parseTrustedHttpOrigin(q.get("origin") ?? ""),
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
  // popup 直接满窗展开；没有有效 origin 说明不在 loader 的 iframe 里（直接访问 /embed.html），
  // 也默认展开——否则直接访客看到的是一整页黑底加一颗小球，会以为页面坏了。
  const [open, setOpen] = useState(() => {
    const { origin, isPopup } = queryParams();
    return isPopup || !origin;
  });
  const [unread, setUnread] = useState(false);
  const isPopup = queryParams().isPopup;

  // 与主站同一份对话状态机；差异都在 options 里：不记心情轨迹、不调服务端 TTS、
  // 收起时安静地攒未读、没有 toast 就只有 console。
  const {
    turns,
    mood,
    care,
    orbState,
    speakingIndex,
    setTurns,
    setMood,
    stopAll,
    handlers,
  } = useChatThread({
    serverTts: false,
    trackMarks: false,
    onFinished: () => {
      if (!open) setUnread(true);
    },
    onError: (msg) => {
      if (open) console.warn("[lumina]", msg);
    },
    canAutoRead: () => open,
  });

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
    if (!open) stopAll();
  }, [open, stopAll]);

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
        const token = store.token;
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
  }, [setTurns, setMood]);

  // ── 收起态：气泡（iframe 已是深色圆形卡片，这里只画光球）──
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => toggle(true)}
        title="和微光说说话"
        aria-label={unread && booted ? "微光有新消息，点击打开" : "打开微光"}
        className="relative grid h-[88px] w-[88px] place-items-center rounded-full"
      >
        <div
          aria-hidden="true"
          className="absolute inset-4 rounded-full opacity-45"
          style={{
            background: `radial-gradient(circle, ${cssFor(mood)} 0%, transparent 70%)`,
            filter: "blur(8px)",
          }}
        />
        <div
          aria-hidden="true"
          className="orb-breathe relative h-[52px] w-[52px] rounded-full transition-transform duration-500 hover:scale-105"
          style={{
            background: `radial-gradient(circle at 40% 36%, rgba(255,255,255,.9) 0%, ${cssFor(
              mood,
            )} 38%, rgba(11,13,18,.95) 82%)`,
            boxShadow: `0 0 26px ${cssFor(mood)}66`,
          }}
        />
        {unread && booted && (
          <span
            aria-hidden="true"
            className="absolute right-3.5 top-3.5 h-3 w-3 rounded-full bg-amber-300 shadow-[0_0_8px_rgba(252,211,77,.9)]"
          />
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
          <h1 className="font-serif text-[14px] tracking-[0.2em] text-white/85">微光</h1>
          {preset && (
            <span className="text-[10px] tracking-wide text-white/30">{preset.providerLabel}</span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => toggle(false)}
            aria-label="收起微光"
            className="grid min-h-8 min-w-8 place-items-center rounded-full text-white/45 transition hover:bg-white/10 hover:text-white"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4 fill-none stroke-current stroke-2" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      {/* 主体 */}
      <main className="flex min-h-0 flex-1 flex-col">
        {failed ? (
          <div role="alert" className="flex flex-1 items-center justify-center px-6 text-center text-[13px] leading-6 text-white/40">
            {failed}
          </div>
        ) : !booted ? (
          <div role="status" className="flex flex-1 items-center justify-center text-[13px] text-white/30">
            正在点亮…
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="relative flex flex-col items-center pt-1 pb-2">
              <SoulSphere mood={mood} state={orbState} className="h-24 w-24" />
            </div>
            {turns.length === 0 && preset?.greeting && (
              <div className="px-5 pb-1">
                <div className="rise pretty-text max-w-[92%] rounded-2xl border border-white/8 bg-white/[0.04] px-4 py-3 text-[13.5px] leading-6 text-white/75">
                  {preset.greeting}
                </div>
              </div>
            )}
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
          </div>
        )}
      </main>
    </div>
  );
}
