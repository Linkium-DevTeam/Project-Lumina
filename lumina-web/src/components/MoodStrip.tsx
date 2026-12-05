import { cssFor, EMOTION_LABEL } from "../soul/palette.js";
import type { Mood } from "../lib/api.js";

/** 光球下方的一串"心情圆点"：今晚这场对话的情绪轨迹。 */
export default function MoodStrip({ moods }: { moods: Array<Mood & { at: string }> }) {
  if (moods.length === 0) return <div className="h-3" aria-hidden="true" />;

  const shown = moods.slice(-14);
  const summary = shown
    .map((m) => `${EMOTION_LABEL[m.emotion]} ${Math.round(m.intensity * 100)}%`)
    .join("，");

  return (
    <div
      role="img"
      aria-label={`今晚的情绪轨迹：${summary}`}
      className="flex h-3 items-center justify-center gap-1.5"
    >
      {shown.map((m, i) => {
        const size = 5 + m.intensity * 5;
        return (
          <span
            key={`${m.at}-${i}`}
            aria-hidden="true"
            title={`${EMOTION_LABEL[m.emotion]} · ${Math.round(m.intensity * 100)}%`}
            className="inline-block rounded-full transition-[transform,opacity] duration-500 hover:scale-125"
            style={{
              width: size,
              height: size,
              background: cssFor(m),
              opacity: 0.4 + m.intensity * 0.55,
            }}
          />
        );
      })}
    </div>
  );
}
