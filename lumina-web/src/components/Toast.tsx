import { IconX } from "./icons.js";

/** 轻提示：贴在输入框上方，读屏可感知（aria-live），不抢焦点。 */
export default function Toast({ message, onClose }: { message: string; onClose: () => void }) {
  if (!message) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-[calc(6.5rem+var(--safe-b))] z-30 flex justify-center px-6"
    >
      <div className="pointer-events-auto fadein flex max-w-[min(34rem,100%)] items-start gap-2.5 rounded-2xl border border-white/12 bg-[#171b24]/95 px-4 py-2.5 shadow-[0_12px_40px_rgba(0,0,0,.45)] backdrop-blur">
        <p className="text-[13px] leading-6 text-white/85">{message}</p>
        <button
          onClick={onClose}
          aria-label="关闭提示"
          className="-mr-1 mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full text-white/40 transition hover:bg-white/10 hover:text-white/80"
        >
          <IconX className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}
