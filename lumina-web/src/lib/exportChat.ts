import { EMOTION_LABEL } from "../soul/palette.js";
import type { ChatTurn, Mood } from "./api.js";

/** 将当前对话与心情轨迹格式化为整洁的 Markdown 文本。 */
export function formatChatMarkdown(
  turns: ChatTurn[],
  moods: Array<Mood & { at: string }>,
  nickname?: string,
): string {
  const now = new Date();
  const dateStr = now.toLocaleString("zh-CN", { hour12: false });
  const lines: string[] = [
    "# 微光 Lumina · 对话存档",
    "",
    `- 导出时间：${dateStr}`,
    ...(nickname ? [`- 称呼：${nickname}`] : []),
    `- 对话轮数：${turns.length} 条消息`,
  ];

  if (moods.length > 0) {
    const moodSummary = moods
      .slice(-14)
      .map((m) => `${EMOTION_LABEL[m.emotion]}（${Math.round(m.intensity * 100)}%）`)
      .join(" → ");
    lines.push(`- 心情轨迹：${moodSummary}`);
  }

  lines.push("", "---", "");

  const speakerUser = nickname || "我";
  for (const t of turns) {
    const who = t.role === "user" ? speakerUser : "微光";
    lines.push(`### ${who}`, "", t.content.trim(), "");
  }

  return lines.join("\n");
}

/** 触发浏览器下载 .md 存档文件。 */
export function downloadChatMarkdown(
  turns: ChatTurn[],
  moods: Array<Mood & { at: string }>,
  nickname?: string,
): void {
  const md = formatChatMarkdown(turns, moods, nickname);
  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().slice(0, 10);
  const a = document.createElement("a");
  a.href = url;
  a.download = `lumina-chat-${stamp}.md`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
