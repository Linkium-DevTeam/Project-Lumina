import { api, type PoolStatusDto } from "../../lib/api.js";
import { Section, Stat, Toggle, type Act } from "./ui.js";

export default function AidSection({ pool, act }: { pool: PoolStatusDto | null; act: Act }) {
  return (
    <Section title="互助模式" hint="没子弹的时候，借一束别人的光。">
      <div className="flex items-center justify-between rounded-2xl border border-white/8 bg-white/[0.02] px-4 py-3">
        <div className="min-w-0 pr-3">
          <p className="text-[13.5px] text-white/80">开启互助</p>
          <p className="mt-0.5 text-[11px] leading-5 text-white/38">
            没有可用钥匙时，用池中他人捐赠的钥匙继续
          </p>
        </div>
        <Toggle
          on={pool?.aidMode ?? false}
          label="互助模式"
          onChange={(v) =>
            act(async () => {
              await api.setAidMode(v);
            }, v ? "已开启互助模式" : "已关闭互助模式")
          }
        />
      </div>

      <div className="mt-2.5 grid grid-cols-2 gap-2">
        <Stat label="池中钥匙" value={pool ? String(pool.poolKeys) : "—"} />
        <Stat
          label="今日已用"
          value={pool ? `${pool.usedToday}/${pool.poolDailyLimit}` : "—"}
          bar={pool ? pool.usedToday / Math.max(1, pool.poolDailyLimit) : 0}
        />
      </div>
    </Section>
  );
}
