import { useEffect, useRef } from "react";
import { useModal } from "../lib/useModal.js";

interface Props {
  open: boolean;
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** danger = 不可逆操作，确认按钮用暖红 */
  tone?: "default" | "danger";
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** 二次确认：用于清空对话、删除钥匙等不可逆操作。 */
export default function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = "确认",
  cancelLabel = "取消",
  tone = "default",
  busy = false,
  onConfirm,
  onClose,
}: Props) {
  useModal(open, onClose);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) cancelRef.current?.focus();
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] grid place-items-center bg-black/55 p-6 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        className="fadein w-full max-w-sm rounded-3xl border border-white/10 bg-[#12151d] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="confirm-title" className="font-serif text-[17px] text-white/95">
          {title}
        </h2>
        {body && <p className="mt-2.5 text-[13px] leading-6 text-white/55">{body}</p>}
        <div className="mt-6 flex gap-2.5">
          <button
            ref={cancelRef}
            onClick={onClose}
            className="flex-1 rounded-xl border border-white/12 py-2.5 text-[13.5px] text-white/75 transition hover:bg-white/8"
          >
            {cancelLabel}
          </button>
          <button
            onClick={onConfirm}
            disabled={busy}
            className={`flex-1 rounded-xl py-2.5 text-[13.5px] font-medium transition disabled:opacity-50 ${
              tone === "danger"
                ? "bg-rose-300/90 text-[#1a0b0d] hover:bg-rose-300"
                : "bg-white/90 text-[#0b0d12] hover:bg-white"
            }`}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
