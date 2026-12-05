import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import { chatStream, store, type CareInfo, type ChatTurn, type TurnMode, type UsageInfo } from "../lib/api.js";
import {
  copyToClipboard,
  isImeComposing,
  nextDistinctAnnouncement,
} from "../lib/webPlatform.js";
import type { OrbState } from "../soul/orb.js";
import CareCard from "./CareCard.js";
import { IconArrowDown, IconCheck, IconCopy, IconEdit, IconRefresh, IconVolume } from "./icons.js";

interface Props {
  turns: ChatTurn[];
  /** 正在流式生成中的救助卡（本轮命中危机协议时出现） */
  care: CareInfo | null;
  speakingIndex: number | null;
  onSpeak: (text: string, index: number | null) => void;
  onUserTurn: (content: string) => void;
  onAssistantDelta: (chunk: string, full: string) => void;
  onAssistantMood: (mood: import("../lib/api.js").Mood | null) => void;
  onAssistantCare: (care: CareInfo | null) => void;
  onAssistantDone: (
    finalText: string,
    source: string | null,
    care: CareInfo | null,
    usage: UsageInfo | null,
  ) => void;
  /** 重新生成前：把最后一条助手回复从界面上撤掉 */
  onRegenerateStart: () => void;
  /** 编辑上一条提问：替换文本并撤掉旧回复 */
  onEditLastUser: (text: string) => void;
  onStateChange: (s: OrbState) => void;
  onError: (msg: string) => void;
  /** 是否注入本地「记忆便签」（主站启用，嵌入端不启用） */
  includeMemories?: boolean;
}

const SOURCE_BADGE: Record<string, string> = {
  own: "自有之光",
  pool: "互助之光",
  mock: "演示之光",
};

/** 用户是否"贴底"：贴底才跟随新内容，否则允许上翻历史。 */
const STICK_THRESHOLD = 80;
const MAX_LEN = 4000;

/** 空状态的开场引导：给不知从何说起的人一个台阶。 */
const STARTERS = ["今天有点累", "睡不着，脑子停不下来", "有件小事想讲", "就想有人陪我说说话"];

interface TurnProps {
  turn: ChatTurn;
  index: number;
  deferred?: boolean;
  speaking: boolean;
  streaming: boolean;
  canEdit?: boolean;
  canRegenerate?: boolean;
  onSpeak: (text: string, index: number | null) => void;
  onContinue: () => void;
  onEdit?: (text: string) => void;
  onRegenerate?: () => void;
}

const actionCls =
  "flex min-h-7 min-w-7 items-center justify-center gap-1 rounded-full px-2 py-1 text-[11px] text-white/45 transition hover:bg-white/8 hover:text-white/80";

/**
 * 单条消息（memo）：流式增量只替换最后一条的 turn 对象，
 * 其余历史消息引用不变，不会随每个 delta 重渲染。
 */
const MemoTurn = memo(function MemoTurn({
  turn,
  index,
  deferred = false,
  speaking,
  streaming,
  canEdit = false,
  canRegenerate = false,
  onSpeak,
  onContinue,
  onEdit,
  onRegenerate,
}: TurnProps) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const [copyStatus, setCopyStatus] = useState("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(turn.content);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editFormRef = useRef<HTMLFormElement>(null);
  const editFieldId = useId();

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const onCopy = async () => {
    const ok = await copyToClipboard(turn.content);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    setCopyState(ok ? "copied" : "failed");
    const msg = nextDistinctAnnouncement(ok ? "已复制" : "复制失败");
    setCopyStatus("");
    requestAnimationFrame(() => setCopyStatus(msg));
    copyTimer.current = setTimeout(() => {
      setCopyState("idle");
      setCopyStatus("");
    }, 1800);
  };

  if (turn.role === "user") {
    if (editing) {
      const save = () => {
        const text = draft.trim();
        if (!text || text === turn.content.trim()) return;
        setEditing(false);
        onEdit?.(text);
      };
      return (
        <div className="rise flex flex-col items-end gap-1.5">
          <form
            ref={editFormRef}
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
            className="w-full max-w-[92%] rounded-3xl rounded-br-lg border border-teal-200/25 bg-white/[0.06] p-1.5"
          >
            <label htmlFor={editFieldId} className="sr-only">
              编辑这条消息
            </label>
            <textarea
              id={editFieldId}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setEditing(false);
                  setDraft(turn.content);
                }
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !isImeComposing(e.nativeEvent)) {
                  e.preventDefault();
                  editFormRef.current?.requestSubmit();
                }
              }}
              autoFocus
              rows={Math.min(6, Math.max(1, Math.ceil(draft.length / 34)))}
              maxLength={MAX_LEN}
              className="w-full resize-none bg-transparent px-3 py-2 text-base leading-7 text-white/90 outline-none sm:text-[14.5px]"
            />
            <div className="flex items-center justify-between gap-2 px-1 pt-1">
              <span className="text-[10.5px] text-white/30">⌘/Ctrl + Enter 保存</span>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setDraft(turn.content);
                  }}
                  className="rounded-full px-2.5 py-1 text-[11px] text-white/55 hover:bg-white/8"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={!draft.trim() || draft.trim() === turn.content.trim()}
                  className="rounded-full bg-white/90 px-3 py-1 text-[11px] font-medium text-[#0b0d12] transition hover:bg-white disabled:opacity-35"
                >
                  保存并重新回答
                </button>
              </div>
            </div>
          </form>
        </div>
      );
    }

    return (
      <div className={`rise turn-group flex flex-col items-end gap-1 ${deferred ? "turn-deferred" : ""}`}>
        <div className="max-w-[82%] rounded-3xl rounded-br-lg border border-white/8 bg-white/[0.055] px-4 py-2.5 text-[14.5px] leading-7 whitespace-pre-wrap text-white/85">
          {turn.content}
        </div>
        <div className="turn-actions flex items-center gap-0.5">
          {canEdit && !streaming && (
            <button
              type="button"
              onClick={() => {
                setDraft(turn.content);
                setEditing(true);
              }}
              aria-label="编辑这条消息"
              className={actionCls}
            >
              <IconEdit className="h-3 w-3" />
              <span className="hidden sm:inline">编辑</span>
            </button>
          )}
          <button
            type="button"
            onClick={onCopy}
            aria-label="复制这条消息"
            data-copied={copyState === "copied" ? "" : undefined}
            data-failed={copyState === "failed" ? "" : undefined}
            className={actionCls}
          >
            {copyState === "copied" ? <IconCheck className="h-3 w-3" /> : <IconCopy className="h-3 w-3" />}
            <span className="hidden sm:inline">
              {copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制"}
            </span>
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {copyStatus}
          </span>
        </div>
      </div>
    );
  }

  const isStreaming = streaming;

  return (
    <div className={`rise ${deferred ? "turn-deferred" : ""}`}>
      <div className="turn-group flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className={`mt-[11px] h-1.5 w-1.5 shrink-0 rounded-full bg-teal-300/70 shadow-[0_0_8px_rgba(94,200,220,.8)] ${
            isStreaming ? "animate-pulse" : ""
          }`}
        />
        <div className="min-w-0 max-w-[85%]">
          <p
            className={`pt-1 text-[14.5px] leading-7 whitespace-pre-wrap text-white/88 ${
              isStreaming ? "caret" : ""
            }`}
          >
            {turn.content}
          </p>

          {/* 悬停/键盘聚焦时出现的操作行（触屏设备常显） */}
          {!isStreaming && (
            <div className="turn-actions mt-1 flex items-center gap-1">
              <button
                type="button"
                onClick={onCopy}
                data-copied={copyState === "copied" ? "" : undefined}
                data-failed={copyState === "failed" ? "" : undefined}
                className={actionCls}
                aria-label="复制这条回复"
              >
                {copyState === "copied" ? <IconCheck className="h-3 w-3" /> : <IconCopy className="h-3 w-3" />}
                <span className="hidden sm:inline">
                  {copyState === "copied" ? "已复制" : copyState === "failed" ? "复制失败" : "复制"}
                </span>
              </button>
              <span className="sr-only" role="status" aria-live="polite">
                {copyStatus}
              </span>
              <button
                type="button"
                onClick={() => onSpeak(turn.content, speaking ? null : index)}
                className={`flex min-h-7 min-w-7 items-center justify-center gap-1 rounded-full px-2 py-1 text-[11px] transition hover:bg-white/8 ${
                  speaking ? "text-teal-200/90" : "text-white/45 hover:text-white/80"
                }`}
                aria-label={speaking ? "停止朗读" : "朗读这条回复"}
              >
                <IconVolume className="h-3 w-3" />
                <span className="hidden sm:inline">{speaking ? "停止" : "朗读"}</span>
              </button>
              {canRegenerate && (
                <button
                  type="button"
                  onClick={onRegenerate}
                  className={actionCls}
                  aria-label="重新生成这条回复"
                >
                  <IconRefresh className="h-3 w-3" />
                  <span className="hidden sm:inline">重新生成</span>
                </button>
              )}
              {/* 上游回传的 token 用量：悬停时才露出来，不抢正文注意力 */}
              {turn.usage && (
                <span
                  className="ml-1 text-[10px] tabular-nums text-white/22"
                  title={`输入 ${turn.usage.promptTokens} tokens · 输出 ${turn.usage.completionTokens} tokens`}
                  aria-label={`本轮用量：输入 ${turn.usage.promptTokens}，输出 ${turn.usage.completionTokens} tokens`}
                >
                  {turn.usage.promptTokens + turn.usage.completionTokens} tokens
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      {turn.care && <CareCard care={turn.care} onContinue={onContinue} />}
    </div>
  );
});

export default function ChatView({
  turns,
  care,
  speakingIndex,
  onSpeak,
  onUserTurn,
  onAssistantDelta,
  onAssistantMood,
  onAssistantCare,
  onAssistantDone,
  onRegenerateStart,
  onEditLastUser,
  onStateChange,
  onError,
  includeMemories = false,
}: Props) {
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [source, setSource] = useState<string | null>(null);
  const [showJump, setShowJump] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const jumpBtnRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fullRef = useRef("");
  const stickRef = useRef(true);
  const streamingRef = useRef(false);
  const inputId = useId();

  // ── 流式增量合帧：每个 delta 只累加到 ref，rAF 里合并成一次 setState ──
  const pendingRef = useRef<{ chunk: string; full: string } | null>(null);
  const rafRef = useRef(0);

  const flushDelta = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    const p = pendingRef.current;
    if (!p) return;
    pendingRef.current = null;
    onAssistantDelta(p.chunk, p.full);
  }, [onAssistantDelta]);

  const queueDelta = useCallback(
    (chunk: string, full: string) => {
      const prev = pendingRef.current;
      pendingRef.current = { full, chunk: prev ? prev.chunk + chunk : chunk };
      if (rafRef.current) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        const p = pendingRef.current;
        if (!p) return;
        pendingRef.current = null;
        onAssistantDelta(p.chunk, p.full);
      });
    },
    [onAssistantDelta],
  );

  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    },
    [],
  );

  // 贴底才跟随滚动；用户上翻后不要抢他的位置
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [turns, care, streaming]);

  const focusInput = useCallback(() => {
    inputRef.current?.focus();
  }, []);

  const jumpToLatest = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const useStarter = useCallback(
    (text: string) => {
      setInput(text);
      focusInput();
    },
    [focusInput],
  );

  /**
   * 发起一轮对话。append 用本地 turns 作为历史；
   * regenerate / edit 由服务端按落库记录重建上下文，客户端只需给模式。
   */
  const startStream = useCallback(
    async (message: string, mode: TurnMode, history: ChatTurn[]) => {
      setStreaming(true);
      streamingRef.current = true;
      setSource(null);
      fullRef.current = "";
      pendingRef.current = null;
      onStateChange("thinking");
      stickRef.current = true;

      const ac = new AbortController();
      abortRef.current = ac;

      try {
        await chatStream(
          message,
          history,
          {
            onMeta: (meta) => setSource(SOURCE_BADGE[meta.source] ?? meta.provider),
            onDelta: (chunk) => {
              fullRef.current += chunk;
              queueDelta(chunk, fullRef.current);
              onStateChange("speaking");
            },
            onMood: (mood) => onAssistantMood(mood),
            onCare: (c) => onAssistantCare(c),
            onDone: (info) => {
              flushDelta();
              onAssistantDone(
                info.text || fullRef.current,
                info.source,
                info.care ?? null,
                info.usage ?? null,
              );
              setStreaming(false);
              streamingRef.current = false;
              onStateChange("idle");
            },
            onError: (err) => {
              flushDelta();
              onError(err.message);
              setStreaming(false);
              streamingRef.current = false;
              onStateChange("idle");
            },
          },
          ac.signal,
          mode,
          includeMemories ? store.activeMemories() : undefined,
        );
      } catch {
        // 用户中止 / 流读取中断：错误已由 onError 或中止语义处理，这里只负责复位
      } finally {
        // 正常结束 / 用户中止 / 读取报错都要落盘已收到的增量并复位状态
        flushDelta();
        setStreaming(false);
        streamingRef.current = false;
        onStateChange("idle");
      }
    },
    [flushDelta, includeMemories, onAssistantCare, onAssistantDone, onAssistantMood, onError, onStateChange, queueDelta],
  );

  function send() {
    const message = input.trim();
    if (!message || streamingRef.current) return;
    setInput("");
    onUserTurn(message);
    void startStream(message, "append", turns);
  }

  // memo 组件需要稳定引用：逻辑每次渲染更新到 ref，回调本身保持不变
  const regenerateRef = useRef<() => void>(() => {});
  regenerateRef.current = () => {
    if (streamingRef.current) return;
    onRegenerateStart();
    void startStream("", "regenerate", []);
  };

  const editRef = useRef<(text: string) => void>(() => {});
  editRef.current = (text: string) => {
    if (streamingRef.current) return;
    onEditLastUser(text);
    void startStream(text, "edit", []);
  };

  const onRegenerate = useCallback(() => regenerateRef.current(), []);
  const onEdit = useCallback((text: string) => editRef.current(text), []);

  const lastUserIndex = turns.findLastIndex((t) => t.role === "user");
  const last = turns[turns.length - 1];
  const awaiting = streaming && (!last || last.role === "user");
  const nearLimit = input.length > MAX_LEN - 800;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* 消息区 */}
      <div
        ref={scrollRef}
        tabIndex={-1}
        onScroll={(e) => {
          const el = e.currentTarget;
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
          stickRef.current = atBottom;
          if (atBottom && document.activeElement === jumpBtnRef.current) {
            el.focus({ preventScroll: true });
          }
          setShowJump(!atBottom);
        }}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="对话记录"
        className="lumina-scroll lumina-scroll-shadows min-h-0 flex-1 overflow-y-auto px-5 scroll-pb-16 outline-none"
      >
        <div
          className={`mx-auto flex max-w-2xl flex-col gap-5 pb-4 ${
            turns.length === 0 && !streaming ? "min-h-full justify-center" : ""
          }`}
        >
          {turns.length === 0 && !streaming && (
            <div className="fadein flex flex-col items-center gap-6 text-center">
              <div>
                <h2 className="font-serif text-[19px] tracking-wide text-white/85">今晚想从哪儿说起？</h2>
                <p className="pretty-text mt-2 text-[13px] leading-6 text-white/42">
                  不用组织语言，也不用讲得清楚。想到哪儿，说到哪儿。
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {STARTERS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => useStarter(s)}
                    className="rounded-full border border-white/10 bg-white/[0.03] px-4 py-2.5 text-[12.5px] text-white/65 transition hover:border-white/20 hover:bg-white/[0.07] hover:text-white/90"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {turns.map((t, i) => (
            <MemoTurn
              key={i}
              turn={t}
              index={i}
              deferred={turns.length > 16 && i < turns.length - 12}
              speaking={speakingIndex === i}
              streaming={streaming && i === turns.length - 1 && t.role === "assistant"}
              canEdit={i === lastUserIndex && !streaming}
              canRegenerate={i === turns.length - 1 && t.role === "assistant" && !streaming}
              onSpeak={onSpeak}
              onContinue={focusInput}
              onEdit={onEdit}
              onRegenerate={onRegenerate}
            />
          ))}

          {/* 首字未到：让"空等"有形状 */}
          {awaiting && (
            <div className="rise flex items-center gap-2.5" role="status" aria-label="微光正在思考">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-teal-300/70 shadow-[0_0_8px_rgba(94,200,220,.8)]" />
              <span className="flex items-center gap-1 text-[12.5px] text-white/40">
                正在想
                <span className="thinking-dot" aria-hidden="true" />
                <span className="thinking-dot" style={{ animationDelay: "0.18s" }} aria-hidden="true" />
                <span className="thinking-dot" style={{ animationDelay: "0.36s" }} aria-hidden="true" />
              </span>
            </div>
          )}

          {care && <CareCard care={care} onContinue={focusInput} />}
          {streaming && source && (
            <div className="text-center text-[10.5px] tracking-[0.18em] text-white/22">· {source} ·</div>
          )}
        </div>
      </div>

      {/* 回到底部 */}
      {showJump && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <button
            ref={jumpBtnRef}
            type="button"
            onClick={jumpToLatest}
            className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-white/12 bg-[#151922]/92 px-3 py-1.5 text-[11.5px] text-white/65 shadow-lg backdrop-blur transition hover:bg-[#1b2029] hover:text-white/90"
          >
            <IconArrowDown className="h-3.5 w-3.5" />
            回到最新
          </button>
        </div>
      )}

      {/* 输入区 */}
      <div className="pl-[max(1rem,var(--safe-l))] pr-[max(1rem,var(--safe-r))] pt-2 pb-safe sm:pl-[max(1.25rem,var(--safe-l))] sm:pr-[max(1.25rem,var(--safe-r))]">
        <form
          ref={formRef}
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
          className="mx-auto max-w-2xl"
        >
          <div className="flex items-end gap-2">
            <div className="relative w-full">
              <label htmlFor={inputId} className="sr-only">
                输入想说的话
              </label>
              <textarea
                id={inputId}
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onFocus={() => onStateChange("listening")}
                onBlur={() => onStateChange("idle")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (isImeComposing(e.nativeEvent)) return;
                    formRef.current?.requestSubmit();
                  }
                }}
                rows={1}
                maxLength={MAX_LEN}
                enterKeyHint="send"
                placeholder="说点什么…"
                className="max-h-40 min-h-[52px] w-full resize-none rounded-[26px] border border-white/10 bg-white/[0.04] px-5 py-3.5 text-base leading-6 text-white/90 outline-none transition-colors placeholder:text-white/35 focus:border-teal-200/35 focus:bg-white/[0.055] sm:text-[14.5px]"
              />
            </div>
            {streaming ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="grid h-[52px] w-[52px] shrink-0 place-items-center rounded-full border border-white/15 bg-white/10 text-white/80 transition hover:bg-white/15"
                aria-label="停止生成"
              >
                <span className="block h-3 w-3 rounded-[3px] bg-current" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="grid h-[52px] w-[52px] shrink-0 place-items-center rounded-full bg-white/90 text-[#0b0d12] transition hover:bg-white disabled:opacity-25"
                aria-label="发送"
              >
                <svg viewBox="0 0 24 24" className="h-5 w-5 fill-none stroke-current stroke-2" aria-hidden="true">
                  <path d="M12 19V5M5 12l7-7 7 7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
          </div>
          <div className="mt-2 flex items-center justify-between px-2 text-[10.5px] text-white/28">
            <span className="hidden sm:inline">Enter 发送 · Shift + Enter 换行</span>
            <span className="sm:hidden" />
            {nearLimit ? (
              <span className={input.length >= MAX_LEN ? "text-amber-200/80" : ""}>
                {input.length}/{MAX_LEN}
              </span>
            ) : (
              <span />
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
