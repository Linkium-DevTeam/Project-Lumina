import { useId, useRef } from "react";
import { HOTLINES } from "../lib/hotlines.js";
import { useModalDialog } from "../lib/useModal.js";
import { closeTopLayer } from "../lib/webPlatform.js";
import { IconPhone, IconX } from "./icons.js";

export default function Hotlines({ open, onClose }: { open: boolean; onClose: () => void }) {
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
      <div className="lumina-scroll lumina-scroll-shadows max-h-[calc(100dvh-2.5rem)] overflow-y-auto rounded-3xl border border-white/10 bg-[#11141b] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <h1 id={titleId} className="font-serif text-lg text-white/95">
            需要真实的帮助？
          </h1>
          <button
            type="button"
            autoFocus
            onClick={dismiss}
            aria-label="关闭"
            className="-mr-1 -mt-1 grid min-h-9 min-w-9 shrink-0 place-items-center rounded-full text-white/45 transition hover:bg-white/10 hover:text-white"
          >
            <IconX className="h-4 w-4" />
          </button>
        </div>

        <p className="pretty-text mt-2 text-[13px] leading-6 text-white/55">
          微光愿意陪你，但有些时刻需要同样真实的人。拨打下面的电话，和专业的人说说话——这不是软弱，是照顾自己。
        </p>

        <ul className="mt-5 flex flex-col gap-2.5" role="list">
          {HOTLINES.map((h) => (
            <li key={h.phone}>
              <a
                href={`tel:${h.phone}`}
                className="group flex items-center justify-between gap-3 rounded-2xl border border-white/8 bg-white/[0.03] px-4 py-3 transition hover:border-white/15 hover:bg-white/[0.07]"
              >
                <span className="min-w-0">
                  <span className="block text-[14px] text-white/85">{h.name}</span>
                  <span className="mt-0.5 block text-[11px] leading-5 text-white/40">{h.note}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-teal-200/85 px-3.5 py-1.5 text-[12.5px] font-medium text-[#06131a] transition group-hover:bg-teal-200">
                  <IconPhone className="h-3.5 w-3.5" />
                  {h.phone}
                </span>
              </a>
            </li>
          ))}
        </ul>

        <p className="pretty-text mt-4 rounded-xl border border-amber-200/15 bg-amber-200/[0.04] px-3.5 py-2.5 text-[11px] leading-5 text-white/45">
          如果情况紧急（有即时的危险），请直接拨打 <span className="text-amber-100/90">120</span> 或{" "}
          <span className="text-amber-100/90">110</span>。微光不是医疗设备，不能替代诊断与治疗。
        </p>
      </div>
    </dialog>
  );
}
