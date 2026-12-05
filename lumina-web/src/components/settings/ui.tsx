import type { ReactNode } from "react";
import { NATIVE_SWITCH_SUPPORTED } from "../../lib/webPlatform.js";

/** 设置分区里统一的输入框样式（移动端 16px 防 iOS 聚焦缩放） */
export const inputCls =
  "w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-base text-white/90 outline-none transition-colors placeholder:text-white/28 focus:border-teal-200/35 focus:bg-white/[0.05] sm:text-[13px]";

/** 执行一个设置类操作：成功后刷新数据并通知父级 */
export type Act = (fn: () => Promise<unknown>, okMsg?: string) => Promise<void>;

export function Section({
  title,
  hint,
  action,
  children,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[14.5px] font-medium text-white/90">{title}</h2>
          {hint && <p className="pretty-text mt-1 text-[11.5px] leading-5 text-white/45">{hint}</p>}
        </div>
        {action}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Stat({
  label,
  value,
  progress,
}: {
  label: string;
  value: string;
  progress?: { value: number; max: number };
}) {
  return (
    <div className="rounded-xl border border-white/8 bg-white/[0.02] px-3 py-2.5">
      <div className="font-serif text-[15px] tabular-nums text-white/85">{value}</div>
      <div className="mt-0.5 text-[10.5px] text-white/35">{label}</div>
      {progress && progress.value > 0 && (
        <progress
          value={Math.min(progress.max, progress.value)}
          max={Math.max(1, progress.max)}
          aria-label={`${label}：${value}`}
          className="lumina-progress mt-2"
        />
      )}
    </div>
  );
}

export function Toggle({
  id,
  on,
  onChange,
  label,
}: {
  id?: string;
  on: boolean;
  onChange: (v: boolean) => void;
  label?: string;
}) {
  if (NATIVE_SWITCH_SUPPORTED) {
    return (
      <input
        id={id}
        type="checkbox"
        {...({ switch: "" } as Record<string, string>)}
        checked={on}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={id ? undefined : label}
        className="lumina-switch-native shrink-0"
      />
    );
  }
  return (
    <input
      id={id}
      type="checkbox"
      role="switch"
      checked={on}
      onChange={(e) => onChange(e.target.checked)}
      aria-label={id ? undefined : label}
      className="lumina-switch-fallback"
    />
  );
}

export function IconBtn({
  children,
  label,
  danger = false,
  onClick,
}: {
  children: ReactNode;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`grid min-h-9 min-w-9 place-items-center rounded-full transition ${
        danger
          ? "text-white/35 hover:bg-rose-300/12 hover:text-rose-200/90"
          : "text-white/40 hover:bg-white/8 hover:text-white/85"
      }`}
    >
      {children}
    </button>
  );
}

export function Divider() {
  return <hr className="my-5 border-white/6" />;
}
