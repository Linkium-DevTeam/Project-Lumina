import { useCallback, useEffect, useId, useRef, useState } from "react";
import { api, ApiError, type ChatTurn, type KeyDto, type Mood, type PoolStatusDto, type ProviderDto } from "../lib/api.js";
import { useModalDialog } from "../lib/useModal.js";
import { closeTopLayer } from "../lib/webPlatform.js";
import { IconX } from "./icons.js";
import AboutSection from "./settings/AboutSection.js";
import AidSection from "./settings/AidSection.js";
import ConnectionSection from "./settings/ConnectionSection.js";
import KeysSection from "./settings/KeysSection.js";
import MemorySection from "./settings/MemorySection.js";
import VoiceSection from "./settings/VoiceSection.js";
import { Divider, type Act } from "./settings/ui.js";

interface Props {
  id: string;
  open: boolean;
  turns: ChatTurn[];
  moods: Array<Mood & { at: string }>;
  nickname: string;
  onClose: () => void;
  onChanged: () => void; // 互助状态/钥匙变化后通知父级刷新
}

type SettingsTab = "keys" | "memory" | "voice" | "about";

const TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: "keys", label: "互助与钥匙" },
  { id: "memory", label: "记忆与存档" },
  { id: "voice", label: "声音与朗读" },
  { id: "about", label: "连接与关于" },
];

export default function Settings({ id, open, turns, moods, nickname, onClose, onChanged }: Props) {
  const [activeTab, setActiveTab] = useState<SettingsTab>("keys");
  const [keys, setKeys] = useState<KeyDto[]>([]);
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [pool, setPool] = useState<PoolStatusDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const tabRefs = useRef<Record<SettingsTab, HTMLButtonElement | null>>({
    keys: null,
    memory: null,
    voice: null,
    about: null,
  });
  const panelRefs = useRef<Record<SettingsTab, HTMLDivElement | null>>({
    keys: null,
    memory: null,
    voice: null,
    about: null,
  });
  const titleId = useId();
  const tabPrefix = useId();
  useModalDialog(dialogRef, open, onClose);

  /** 模态抽屉内的操作反馈通过内联状态条呈现，避免被模态 inert 屏蔽。 */
  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), 4200);
  }, []);

  useEffect(() => {
    if (!open) {
      setNotice("");
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    }
    return () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    };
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
    if (open) void refresh();
  }, [open, refresh]);

  // 支持浏览器页内查找（hidden="until-found" + beforematch）自动切到命中的选项卡
  useEffect(() => {
    const cleanups: Array<() => void> = [];
    for (const t of TABS) {
      const el = panelRefs.current[t.id];
      if (!el) continue;
      const onMatch = () => setActiveTab(t.id);
      el.addEventListener("beforematch", onMatch);
      cleanups.push(() => el.removeEventListener("beforematch", onMatch));
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }, []);

  const selectTab = useCallback((tab: SettingsTab, focusTab = false) => {
    setActiveTab(tab);
    const btn = tabRefs.current[tab];
    if (btn) {
      btn.scrollIntoView({ block: "nearest", inline: "nearest" });
      if (focusTab) btn.focus();
    }
  }, []);

  const afterChange = useCallback(async () => {
    await refresh();
    onChanged();
  }, [refresh, onChanged]);

  const act: Act = useCallback(
    async (fn, okMsg) => {
      try {
        await fn();
        await afterChange();
        if (okMsg) showNotice(okMsg);
      } catch (e) {
        showNotice(e instanceof ApiError ? e.message : "操作失败");
      }
    },
    [afterChange, showNotice],
  );

  const dismiss = () => {
    const dialog = dialogRef.current;
    if (dialog?.open) void closeTopLayer(dialog);
    else onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      id={id}
      {...({ closedby: "any" } as Record<string, string>)}
      aria-labelledby={titleId}
      className="lumina-drawer"
    >
      <div className="flex h-full w-full flex-col border-l border-white/10 bg-[#0e1118] shadow-[-24px_0_60px_rgba(0,0,0,.35)]">
        <header
          className="flex items-center justify-between px-5 pb-3"
          style={{ paddingTop: "calc(1rem + var(--safe-t))" }}
        >
          <div className="min-w-0">
            <h1 id={titleId} className="font-serif text-lg text-white/95">
              设置
            </h1>
            <p className="mt-0.5 text-[10.5px] tracking-wide text-white/30">
              枪是你的，子弹也是你的
            </p>
          </div>
          <button
            type="button"
            autoFocus
            onClick={dismiss}
            className="grid min-h-9 min-w-9 place-items-center rounded-full text-white/45 transition hover:bg-white/10 hover:text-white"
            aria-label="关闭设置"
          >
            <IconX className="h-4 w-4" />
          </button>
        </header>

        <div
          role="tablist"
          aria-label="设置分组"
          {...({ focusgroup: "tablist nomemory" } as Record<string, string>)}
          onKeyDown={(e) => {
            if (Object.hasOwn(HTMLElement.prototype, "focusGroup")) return;
            const idx = TABS.findIndex((t) => t.id === activeTab);
            if (idx < 0) return;
            let nextIdx = -1;
            if (e.key === "ArrowRight") nextIdx = (idx + 1) % TABS.length;
            else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + TABS.length) % TABS.length;
            else if (e.key === "Home") nextIdx = 0;
            else if (e.key === "End") nextIdx = TABS.length - 1;
            if (nextIdx >= 0) {
              e.preventDefault();
              selectTab(TABS[nextIdx]!.id, true);
            }
          }}
          className="lumina-tablist no-scrollbar px-5"
        >
          {TABS.map((t) => {
            const selected = activeTab === t.id;
            return (
              <button
                key={t.id}
                ref={(el) => {
                  tabRefs.current[t.id] = el;
                }}
                id={`${tabPrefix}-tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                {...(selected ? ({ focusgroupstart: "" } as Record<string, string>) : {})}
                onClick={() => selectTab(t.id)}
                className="lumina-tab"
              >
                {t.label}
              </button>
            );
          })}
        </div>

        <div role="status" aria-live="polite" aria-atomic="true" className="px-5">
          {notice && (
            <div className="fadein mt-3 flex items-start justify-between gap-2 rounded-xl border border-teal-200/20 bg-teal-200/[0.07] px-3.5 py-2 text-[12px] leading-5 text-teal-100/90">
              <span>{notice}</span>
              <button
                type="button"
                onClick={() => setNotice("")}
                aria-label="关闭提示"
                className="-mr-1 grid min-h-6 min-w-6 shrink-0 place-items-center rounded-full text-teal-100/60 transition hover:bg-white/10 hover:text-white"
              >
                <IconX className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>

        <div className="lumina-scroll lumina-scroll-shadows min-h-0 flex-1 overflow-y-auto">
          <div
            ref={(el) => {
              panelRefs.current.keys = el;
            }}
            role="tabpanel"
            aria-labelledby={`${tabPrefix}-tab-keys`}
            hidden={activeTab !== "keys" ? ("until-found" as unknown as boolean) : undefined}
          >
            <div className="px-5 py-5 pb-safe">
              <AidSection pool={pool} act={act} />
              <Divider />
              <KeysSection
                keys={keys}
                providers={providers}
                loading={loading}
                act={act}
                afterChange={afterChange}
                onToast={showNotice}
              />
            </div>
          </div>

          <div
            ref={(el) => {
              panelRefs.current.memory = el;
            }}
            role="tabpanel"
            aria-labelledby={`${tabPrefix}-tab-memory`}
            hidden={activeTab !== "memory" ? ("until-found" as unknown as boolean) : undefined}
          >
            <div className="px-5 py-5 pb-safe">
              <MemorySection turns={turns} moods={moods} nickname={nickname} onToast={showNotice} />
            </div>
          </div>

          <div
            ref={(el) => {
              panelRefs.current.voice = el;
            }}
            role="tabpanel"
            aria-labelledby={`${tabPrefix}-tab-voice`}
            hidden={activeTab !== "voice" ? ("until-found" as unknown as boolean) : undefined}
          >
            <div className="px-5 py-5 pb-safe">
              <VoiceSection active={open && activeTab === "voice"} />
            </div>
          </div>

          <div
            ref={(el) => {
              panelRefs.current.about = el;
            }}
            role="tabpanel"
            aria-labelledby={`${tabPrefix}-tab-about`}
            hidden={activeTab !== "about" ? ("until-found" as unknown as boolean) : undefined}
          >
            <div className="px-5 py-5 pb-safe">
              <ConnectionSection onSaved={onChanged} onToast={showNotice} />
              <Divider />
              <AboutSection />
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
