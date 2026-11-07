import type { ReactNode } from "react";

/** 设置分区里统一的输入框样式 */
export const inputCls =
  "w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-[13px] text-white/90 outline-none transition-colors placeholder:text-white/28 focus:border-teal-200/35 focus:bg-white/[0.05]";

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
          <h3 className="text-[14.5px] font-medium text-white/90">{title}</h3>
          {hint && <p className="mt-1 text-[11.5px] leading-5 text-white/45">{hint}</p>}
        </div>
        {action}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Stat({ label, value, bar = 0 }: { label: string; value: string; bar?: number }) {
  return (
    <div className="rounded-xl border border-white/8 bg-white/[0.02] px-3 py-2.5">
      <div className="font-serif text-[15px] text-white/85">{value}</div>
      <div className="mt-0.5 text-[10.5px] text-white/35">{label}</div>
      {bar > 0 && (
        <div className="mt-2 h-0.5 overflow-hidden rounded-full bg-white/8">
          <div
            className="h-full rounded-full bg-teal-300/70 transition-all duration-500"
            style={{ width: `${Math.min(100, bar * 100)}%` }}
          />
        </div>
      )}
    </div>
  );
}

export function Toggle({
  on,
  onChange,
  label,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
        on ? "bg-teal-300/80" : "bg-white/15"
      }`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all duration-200 ${
          on ? "left-[22px]" : "left-0.5"
        }`}
      />
    </button>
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
      title={label}
      aria-label={label}
      onClick={onClick}
      className={`grid h-9 w-9 place-items-center rounded-full transition ${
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
