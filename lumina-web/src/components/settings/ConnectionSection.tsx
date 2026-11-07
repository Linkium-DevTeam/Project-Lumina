import { useState } from "react";
import { store } from "../../lib/api.js";
import { Section, inputCls } from "./ui.js";

export default function ConnectionSection({
  onSaved,
  onToast,
}: {
  onSaved: () => void;
  onToast: (msg: string) => void;
}) {
  const [server, setServer] = useState(store.server);
  const [err, setErr] = useState("");

  function save() {
    const raw = server.trim().replace(/\/+$/, "");
    if (raw) {
      try {
        const u = new URL(raw);
        if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("bad");
      } catch {
        setErr("请填写完整的 http:// 或 https:// 地址");
        return;
      }
    }
    setErr("");
    store.server = raw;
    setServer(raw);
    onSaved();
    onToast(raw ? "服务器地址已保存" : "已恢复为同源服务器");
  }

  return (
    <Section title="服务器" hint="默认连接当前部署的同源服务，也可以指向任何自托管的 Lumina。">
      <div className="flex gap-2">
        <input
          value={server}
          onChange={(e) => {
            setServer(e.target.value);
            setErr("");
          }}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && save()}
          placeholder="https://你的域名（留空 = 同源）"
          inputMode="url"
          aria-label="服务器地址"
          aria-invalid={!!err}
          className={inputCls}
        />
        <button
          onClick={save}
          className="shrink-0 rounded-xl border border-white/15 px-4 text-[12.5px] text-white/75 transition hover:bg-white/10 hover:text-white/90"
        >
          保存
        </button>
      </div>
      {err && (
        <p role="alert" className="mt-1.5 text-[11.5px] text-rose-300/85">
          {err}
        </p>
      )}
    </Section>
  );
}
