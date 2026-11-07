import { useEffect, useRef, useState } from "react";
import SoulSphere from "../soul/SoulSphere.js";
import { api } from "../lib/api.js";
import { Spinner } from "./icons.js";

export default function Onboarding({ onReady }: { onReady: (nickname: string) => void }) {
  const [nickname, setNickname] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  // 桌面端直接聚焦；移动端不自动弹键盘（会顶飞整屏）
  useEffect(() => {
    if (window.matchMedia("(min-width: 640px)").matches) inputRef.current?.focus();
  }, []);

  async function lightUp() {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const name = nickname.trim() || "旅人";
      const res = await api.register(name);
      onReady(res.user?.nickname || name);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "点亮失败，稍后再试");
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full flex-col px-6">
      <div className="flex flex-1 flex-col items-center justify-center gap-8 py-8">
        <SoulSphere mood={null} state={busy ? "thinking" : "idle"} className="h-44 w-44 sm:h-52 sm:w-52" />

        <div className="max-w-md text-center">
          <h1 className="font-serif text-[28px] tracking-[0.08em] text-white/95 sm:text-3xl">
            微光 Lumina
          </h1>
          <p className="mt-4 font-serif text-[14.5px] leading-7 text-white/55 italic">
            “There is a crack in everything,
            <br />
            that's how the light gets in.”
          </p>
          <p className="mt-1.5 text-[11.5px] tracking-wide text-white/32">
            万物皆有裂痕，那是光照进来的地方。
          </p>
        </div>

        <div className="flex w-full max-w-xs flex-col gap-2.5">
          <label htmlFor="nickname" className="sr-only">
            怎么称呼你
          </label>
          <input
            id="nickname"
            ref={inputRef}
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) lightUp();
            }}
            maxLength={24}
            placeholder="怎么称呼你？（可以留空）"
            aria-invalid={!!err}
            className="w-full rounded-2xl border border-white/10 bg-white/[0.04] px-5 py-3.5 text-center text-[15px] text-white/90 outline-none transition-colors placeholder:text-white/35 focus:border-teal-200/35 focus:bg-white/[0.055]"
          />
          <button
            onClick={lightUp}
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-[#eaf6f7] px-5 py-3.5 text-[15px] font-medium text-[#08111a] shadow-[0_14px_36px_-16px_rgba(160,220,230,.55)] transition hover:bg-white disabled:opacity-60"
          >
            {busy && <Spinner className="h-4 w-4" />}
            {busy ? "正在点亮…" : "点亮微光"}
          </button>
          {err && (
            <p role="alert" className="text-center text-[12px] leading-5 text-rose-300/85">
              {err}
            </p>
          )}
          <p className="mt-1 text-center text-[10.5px] leading-5 text-white/28">
            不需要邮箱或手机号，也不用真实姓名。
          </p>
        </div>
      </div>

      <p className="pb-safe text-center text-[10.5px] leading-5 text-white/25">
        陪你说话的光。它不是医生，也不能替代专业帮助。
      </p>
    </div>
  );
}
