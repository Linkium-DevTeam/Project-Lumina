import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  closeTopLayer,
  NATIVE_POPOVER_SUPPORTED,
  tryAriaNotify,
} from "../lib/webPlatform.js";
import { IconX } from "./icons.js";

interface Props {
  message: string;
  /** 递增键：同一文案重复触发时仍能重新计时并播报 */
  seq: number;
  /** 有模态对话框打开时暂停展示背景 toast，避免被模态 inert 屏蔽 */
  suppressed?: boolean;
  onClose: () => void;
}

/**
 * 顶层轻提示：使用 popover="manual" 置于顶层、不抢焦点；
 * 悬停或焦点落入关闭按钮时暂停自动消失；优先使用 ariaNotify() 并保留常驻 ARIA live region 回退。
 */
export default function Toast({ message, seq, suppressed = false, onClose }: Props) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const triggerBeforeFocusRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pausedRef = useRef(false);
  const [liveText, setLiveText] = useState("");
  const toastId = useId();

  const visible = Boolean(message) && !suppressed;

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearTimer();
    if (!visible || pausedRef.current) return;
    timerRef.current = setTimeout(() => {
      onClose();
    }, 4200);
  }, [clearTimer, onClose, visible]);

  // 同步 popover 显隐与顶层进退场
  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return;

    if (visible) {
      el.removeAttribute("data-closing");
      el.dataset.open = "true";
      if (NATIVE_POPOVER_SUPPORTED && typeof el.showPopover === "function") {
        try {
          if (!el.matches(":popover-open")) el.showPopover();
        } catch {
          // 忽略浏览器状态竞争
        }
      }
      // 优先 ariaNotify()，不支持时写入常驻 live region
      if (!tryAriaNotify(message)) {
        setLiveText("");
        const raf = requestAnimationFrame(() => setLiveText(message));
        return () => cancelAnimationFrame(raf);
      }
    } else {
      el.dataset.open = "false";
      if (NATIVE_POPOVER_SUPPORTED && el.matches(":popover-open")) {
        void closeTopLayer(el);
      }
      setLiveText("");
    }
  }, [visible, message, seq]);

  useEffect(() => {
    scheduleHide();
    return clearTimer;
  }, [scheduleHide, clearTimer, seq]);

  const handleManualClose = () => {
    clearTimer();
    const returnTo = triggerBeforeFocusRef.current;
    onClose();
    if (returnTo && returnTo.isConnected) {
      returnTo.focus({ preventScroll: true });
    }
  };

  return (
    <div role="region" aria-label="通知">
      {/* 常驻 ARIA live region（ariaNotify 不可用时的标准回退） */}
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveText}
      </p>

      <div
        ref={popoverRef}
        id={toastId}
        {...({ popover: "manual" } as Record<string, string>)}
        onMouseEnter={() => {
          pausedRef.current = true;
          clearTimer();
        }}
        onMouseLeave={() => {
          pausedRef.current = false;
          scheduleHide();
        }}
        onFocus={(e) => {
          pausedRef.current = true;
          clearTimer();
          if (e.relatedTarget instanceof HTMLElement && !popoverRef.current?.contains(e.relatedTarget)) {
            triggerBeforeFocusRef.current = e.relatedTarget;
          }
        }}
        onBlur={(e) => {
          if (!popoverRef.current?.contains(e.relatedTarget as Node | null)) {
            pausedRef.current = false;
            scheduleHide();
          }
        }}
        className="lumina-toast"
      >
        {visible && (
          <div className="flex items-start gap-2.5 rounded-2xl border border-white/12 bg-[#171b24]/95 px-4 py-2.5 shadow-[0_12px_40px_rgba(0,0,0,.45)] backdrop-blur">
            <p className="pretty-text text-[13px] leading-6 text-white/85">{message}</p>
            <button
              type="button"
              {...({ popovertarget: toastId, popovertargetaction: "hide" } as Record<string, string>)}
              onClick={handleManualClose}
              aria-label="关闭提示"
              className="-mr-1 grid min-h-7 min-w-7 shrink-0 place-items-center rounded-full text-white/45 transition hover:bg-white/10 hover:text-white/85"
            >
              <IconX className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
