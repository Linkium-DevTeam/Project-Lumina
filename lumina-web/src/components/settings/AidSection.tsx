import { useEffect, useId, useRef, useState } from "react";
import { api, type PoolStatusDto } from "../../lib/api.js";
import { supportsHintPopover } from "../../lib/webPlatform.js";
import { Section, Stat, Toggle, type Act } from "./ui.js";

export default function AidSection({ pool, act }: { pool: PoolStatusDto | null; act: Act }) {
  const toggleId = useId();
  const hintId = useId();
  const tipId = useId();
  const tipRef = useRef<HTMLDivElement>(null);
  const [tipOpen, setTipOpen] = useState(false);

  useEffect(() => {
    const el = tipRef.current;
    if (!el) return;

    const onBeforeToggle = (e: Event) => {
      const te = e as Event & { newState?: string };
      if (!supportsHintPopover() && te.newState === "open") {
        el.setAttribute("popover", "auto");
      }
    };
    const onToggle = (e: Event) => {
      const te = e as Event & { newState?: string };
      setTipOpen(te.newState === "open");
    };

    el.addEventListener("beforetoggle", onBeforeToggle);
    el.addEventListener("toggle", onToggle);
    return () => {
      el.removeEventListener("beforetoggle", onBeforeToggle);
      el.removeEventListener("toggle", onToggle);
    };
  }, []);

  return (
    <Section
      title="互助模式"
      hint="没子弹的时候，借一束别人的光。"
      action={
        <div className="relative">
          <button
            type="button"
            {...({
              interestfor: tipId,
              popovertarget: tipId,
              popovertargetaction: "show",
            } as Record<string, string>)}
            aria-label="关于互助模式的说明"
            aria-expanded={tipOpen}
            className="grid min-h-7 min-w-7 place-items-center rounded-full border border-white/15 text-[11.5px] text-white/55 transition hover:bg-white/10 hover:text-white/90"
          >
            ?
          </button>
          <div
            ref={tipRef}
            id={tipId}
            role="tooltip"
            {...({ popover: "hint" } as Record<string, string>)}
            className="lumina-toggletip pretty-text"
          >
            互助池里的钥匙由社区用户自愿加密捐赠，仅用于文字对话并受每日配额保护；当你装入自己的钥匙后，会优先使用你自己的钥匙。
          </div>
        </div>
      }
    >
      <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/8 bg-white/[0.02] px-4 py-3">
        <div className="min-w-0">
          <label htmlFor={toggleId} className="block cursor-pointer text-[13.5px] text-white/80">
            开启互助
          </label>
          <p id={hintId} className="mt-0.5 text-[11px] leading-5 text-white/38">
            没有可用钥匙时，用池中他人捐赠的钥匙继续
          </p>
        </div>
        <Toggle
          id={toggleId}
          on={pool?.aidMode ?? false}
          onChange={(v) =>
            act(async () => {
              await api.setAidMode(v);
            }, v ? "已开启互助模式" : "已关闭互助模式")
          }
        />
      </div>

      <div className="mt-2.5 grid grid-cols-2 gap-2">
        <Stat label="池中钥匙" value={pool ? String(pool.poolKeys) : "—"} />
        <Stat
          label="今日已用"
          value={pool ? `${pool.usedToday}/${pool.poolDailyLimit}` : "—"}
          progress={
            pool && pool.usedToday > 0
              ? { value: pool.usedToday, max: Math.max(1, pool.poolDailyLimit) }
              : undefined
          }
        />
      </div>
    </Section>
  );
}
