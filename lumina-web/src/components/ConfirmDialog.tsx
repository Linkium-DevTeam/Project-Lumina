import { useId, useRef } from "react";
import { useModalDialog } from "../lib/useModal.js";
import { closeTopLayer } from "../lib/webPlatform.js";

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

/** 二次确认：基于原生模态 <dialog>（不可逆操作默认聚焦安全按钮）。 */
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
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useModalDialog(dialogRef, open, onClose);

  const dismiss = () => {
    const dialog = dialogRef.current;
    if (dialog?.open) void closeTopLayer(dialog);
    else onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: "any" } as Record<string, string>)}
      aria-labelledby={titleId}
      className="lumina-dialog w-full max-w-sm"
    >
      <div className="rounded-3xl border border-white/10 bg-[#12151d] p-6 shadow-2xl">
        <h1 id={titleId} className="font-serif text-[17px] text-white/95">
          {title}
        </h1>
        {body && <p className="pretty-text mt-2.5 text-[13px] leading-6 text-white/55">{body}</p>}
        <div className="mt-6 flex gap-2.5">
          <button
            type="button"
            autoFocus
            onClick={dismiss}
            className="flex-1 rounded-xl border border-white/12 py-2.5 text-[13.5px] text-white/75 transition hover:bg-white/8"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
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
    </dialog>
  );
}
