import { useId, useRef, useState } from "react";
import {
  MAX_MEMORIES,
  MAX_MEMORY_LEN,
  store,
  type ChatTurn,
  type MemoryNote,
  type Mood,
} from "../../lib/api.js";
import { downloadChatMarkdown, formatChatMarkdown } from "../../lib/exportChat.js";
import { copyToClipboard } from "../../lib/webPlatform.js";
import { IconCopy, IconTrash } from "../icons.js";
import { Divider, IconBtn, Section, Toggle, inputCls } from "./ui.js";

const TEMPLATES = [
  "睡前只想有人听我说，不用给建议",
  "说话可以更简短一点，像老朋友聊天",
  "养了一只猫，最近很黏人",
];

interface Props {
  turns: ChatTurn[];
  moods: Array<Mood & { at: string }>;
  nickname: string;
  onToast: (msg: string) => void;
}

export default function MemorySection({ turns, moods, nickname, onToast }: Props) {
  const [memories, setMemories] = useState<MemoryNote[]>(() => store.memories);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const hintId = useId();

  const persist = (next: MemoryNote[]) => {
    store.memories = next;
    setMemories(store.memories);
  };

  function addMemory() {
    const text = draft.replace(/[\r\n]+/g, " ").trim();
    if (!text) return;
    if (memories.length >= MAX_MEMORIES) {
      onToast(`最多保留 ${MAX_MEMORIES} 条记忆便签`);
      return;
    }
    const next: MemoryNote[] = [
      ...memories,
      { id: crypto.randomUUID(), text: text.slice(0, MAX_MEMORY_LEN), enabled: true },
    ];
    persist(next);
    setDraft("");
    onToast("已记在心里，下次对话会带着它");
  }

  function toggleMemory(id: string, enabled: boolean) {
    persist(memories.map((m) => (m.id === id ? { ...m, enabled } : m)));
  }

  function removeMemory(id: string) {
    persist(memories.filter((m) => m.id !== id));
    onToast("已移除这条记忆");
  }

  async function copyMarkdown() {
    if (turns.length === 0) return;
    const ok = await copyToClipboard(formatChatMarkdown(turns, moods, nickname));
    onToast(ok ? "已复制 Markdown 对话存档" : "复制失败，请尝试下载文件");
  }

  function exportMarkdown() {
    if (turns.length === 0) return;
    downloadChatMarkdown(turns, moods, nickname);
    onToast("已开始下载 Markdown 存档");
  }

  const full = memories.length >= MAX_MEMORIES;

  return (
    <>
      <Section
        title="记忆便签"
        hint="只保存在本机浏览器，不上传服务器库。已启用的便签会随对话静静告诉微光。"
        action={
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-white/35">
            {memories.length}/{MAX_MEMORIES}
          </span>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            addMemory();
          }}
          className="flex gap-2"
        >
          <label htmlFor={inputId} className="sr-only">
            添加一条希望微光记住的事
          </label>
          <input
            id={inputId}
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={MAX_MEMORY_LEN}
            disabled={full}
            enterKeyHint="done"
            aria-describedby={hintId}
            placeholder={full ? "便签已满，可先删掉旧的" : "写一件想让微光记住的小事…"}
            className={inputCls}
          />
          <button
            type="submit"
            disabled={full || !draft.trim()}
            className="shrink-0 rounded-xl bg-white/90 px-4 text-[12.5px] font-medium text-[#0b0d12] transition hover:bg-white disabled:opacity-35"
          >
            记住
          </button>
        </form>

        <p id={hintId} className="mt-1.5 text-[10.5px] text-white/32">
          单条限 {MAX_MEMORY_LEN} 字以内；关闭开关可暂时停用而不删除。
        </p>

        {memories.length < MAX_MEMORIES && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {TEMPLATES.map((tpl) => (
              <button
                key={tpl}
                type="button"
                onClick={() => {
                  setDraft(tpl);
                  inputRef.current?.focus();
                }}
                className="rounded-full border border-white/10 bg-white/[0.02] px-2.5 py-1 text-[11px] text-white/50 transition hover:border-white/20 hover:bg-white/[0.06] hover:text-white/85"
              >
                + {tpl}
              </button>
            ))}
          </div>
        )}

        {memories.length > 0 ? (
          <ul className="mt-3 flex flex-col gap-2" role="list">
            {memories.map((m) => (
              <li
                key={m.id}
                className="flex items-center justify-between gap-3 rounded-2xl border border-white/8 bg-white/[0.02] px-3.5 py-2.5"
              >
                <span
                  className={`min-w-0 flex-1 text-[13px] leading-5 break-words transition-opacity ${
                    m.enabled ? "text-white/85" : "text-white/35 line-through"
                  }`}
                >
                  {m.text}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  <Toggle
                    on={m.enabled}
                    label={m.enabled ? `停用记忆：${m.text}` : `启用记忆：${m.text}`}
                    onChange={(v) => toggleMemory(m.id, v)}
                  />
                  <IconBtn label={`删除记忆：${m.text}`} danger onClick={() => removeMemory(m.id)}>
                    <IconTrash className="h-4 w-4" />
                  </IconBtn>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="mt-3 rounded-2xl border border-dashed border-white/10 px-4 py-5 text-center">
            <p className="text-[12.5px] text-white/40">还没有记住任何小事</p>
            <p className="pretty-text mt-1 text-[11px] text-white/28">
              比如你的偏好、作息，或者任何不需要每次重讲的背景。
            </p>
          </div>
        )}
      </Section>

      <Divider />

      <Section
        title="对话存档"
        hint="把这段对话导出为 Markdown，方便自己留存或离线回看。"
      >
        <div className="rounded-2xl border border-white/8 bg-white/[0.02] p-4">
          <div className="flex items-center justify-between gap-2 text-[12.5px] text-white/65">
            <span>当前对话</span>
            <span className="font-mono text-[12px] tabular-nums text-white/45">
              {turns.length} 条消息
            </span>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={exportMarkdown}
              disabled={turns.length === 0}
              className="flex-1 rounded-xl bg-white/90 px-4 py-2.5 text-[12.5px] font-medium text-[#0b0d12] transition hover:bg-white disabled:opacity-35"
            >
              下载 Markdown (.md)
            </button>
            <button
              type="button"
              onClick={() => void copyMarkdown()}
              disabled={turns.length === 0}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-white/15 px-3.5 py-2.5 text-[12.5px] text-white/75 transition hover:bg-white/10 hover:text-white disabled:opacity-35"
            >
              <IconCopy className="h-3.5 w-3.5" />
              复制全文
            </button>
          </div>
        </div>
      </Section>
    </>
  );
}
