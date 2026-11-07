import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type KeyDto, type PoolStatusDto, type ProviderDto } from "../lib/api.js";
import { useModal } from "../lib/useModal.js";
import { IconX } from "./icons.js";
import AboutSection from "./settings/AboutSection.js";
import AidSection from "./settings/AidSection.js";
import ConnectionSection from "./settings/ConnectionSection.js";
import KeysSection from "./settings/KeysSection.js";
import VoiceSection from "./settings/VoiceSection.js";
import { Divider, type Act } from "./settings/ui.js";

interface Props {
  open: boolean;
  onClose: () => void;
  onChanged: () => void; // 互助状态/钥匙变化后通知父级刷新
  onToast: (msg: string) => void;
}

export default function Settings({ open, onClose, onChanged, onToast }: Props) {
  const [keys, setKeys] = useState<KeyDto[]>([]);
  const [providers, setProviders] = useState<ProviderDto[]>([]);
  const [pool, setPool] = useState<PoolStatusDto | null>(null);
  const [loading, setLoading] = useState(false);

  const asideRef = useRef<HTMLElement>(null);
  useModal(open, onClose);

  // 打开时把焦点交给抽屉本身（读屏会读标题），而不是直接落到关闭按钮
  useEffect(() => {
    if (open) asideRef.current?.focus();
  }, [open]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [k, p, s] = await Promise.all([api.listKeys(), api.providers(), api.poolStatus()]);
      setKeys(k.keys);
      setProviders(p.providers);
      setPool(s);
    } catch {
      // 抽屉打开时的刷新失败静默处理（离线时仍可看本地设置）
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);

  const afterChange = useCallback(async () => {
    await refresh();
    onChanged();
  }, [refresh, onChanged]);

  const act: Act = useCallback(
    async (fn, okMsg) => {
      try {
        await fn();
        await afterChange();
        if (okMsg) onToast(okMsg);
      } catch (e) {
        onToast(e instanceof ApiError ? e.message : "操作失败");
      }
    },
    [afterChange, onToast],
  );

  return (
    <>
      {open && (
        <div className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[2px]" onClick={onClose} />
      )}
      <aside
        ref={asideRef}
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        aria-labelledby="settings-title"
        tabIndex={-1}
        inert={!open}
        className={`fixed top-0 right-0 z-50 flex h-full w-full max-w-md flex-col border-l border-white/10 bg-[#0e1118] shadow-[-24px_0_60px_rgba(0,0,0,.35)] outline-none transition-transform duration-300 ease-out ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <header
          className="flex items-center justify-between border-b border-white/8 px-5 pb-4"
          style={{ paddingTop: "calc(1rem + var(--safe-t))" }}
        >
          <div className="min-w-0">
            <h2 id="settings-title" className="font-serif text-lg text-white/95">
              设置
            </h2>
            <p className="mt-0.5 text-[10.5px] tracking-wide text-white/30">
              枪是你的，子弹也是你的
            </p>
          </div>
          <button
            onClick={onClose}
            className="grid h-9 w-9 place-items-center rounded-full text-white/45 transition hover:bg-white/10 hover:text-white"
            aria-label="关闭设置"
          >
            <IconX className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 pb-safe">
          <AidSection pool={pool} act={act} />
          <Divider />
          <KeysSection
            keys={keys}
            providers={providers}
            loading={loading}
            act={act}
            afterChange={afterChange}
            onToast={onToast}
          />
          <Divider />
          <VoiceSection active={open} />
          <Divider />
          <ConnectionSection onSaved={onChanged} onToast={onToast} />
          <Divider />
          <AboutSection />
        </div>
      </aside>
    </>
  );
}
