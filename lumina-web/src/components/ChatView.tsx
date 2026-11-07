import { memo, useCallback, useEffect, useRef, useState } from "react";
import { chatStream, type CareInfo, type ChatTurn } from "../lib/api.js";
import type { OrbState } from "../soul/orb.js";
import CareCard from "./CareCard.js";
import { IconArrowDown, IconCheck, IconCopy, IconVolume } from "./icons.js";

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
  onAssistantDone: (finalText: string, source: string | null, care: CareInfo | null) => void;
  onStateChange: (s: OrbState) => void;
  onError: (msg: string) => void;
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
  speaking: boolean;
  streaming: boolean;
  onSpeak: (text: string, index: number | null) => void;
  onContinue: () => void;
}

/** 复制到剪贴板（非安全上下文/旧浏览器降级到选区复制）。 */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

/**
 * 单条消息（memo）：流式增量只替换最后一条的 turn 对象，
 * 其余历史消息引用不变，不会随每个 delta 重渲染。
 */
const MemoTurn = memo(function MemoTurn({
  turn,
  index,
  speaking,
  streaming,
  onSpeak,
  onContinue,
}: TurnProps) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const onCopy = async () => {
    const ok = await copyText(turn.content);
    if (!ok) return;
    setCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1600);
  };

  if (turn.role === "user") {
    return (
      <div className="rise group flex flex-col items-end gap-1">
        <div className="max-w-[82%] rounded-3xl rounded-br-lg border border-white/8 bg-white/[0.055] px-4 py-2.5 text-[14.5px] leading-7 whitespace-pre-wrap text-white/85">
          {turn.content}
        </div>
        <button
          onClick={onCopy}
          aria-label="复制这条消息"
          className="mr-1 flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] text-white/30 transition hover:!text-white/70 focus-visible:text-white/70 sm:text-transparent sm:group-hover:text-white/35"
        >
          {copied ? <IconCheck className="h-3 w-3" /> : <IconCopy className="h-3 w-3" />}
          <span className="hidden sm:inline">{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
    );
  }

  const isStreaming = streaming;

  return (
    <div className="rise">
      <div className="group flex items-start gap-2.5">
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

          {/* 悬停/键盘聚焦时出现的操作行 */}
          {!isStreaming && (
            <div className="mt-1 flex items-center gap-1 opacity-100 transition-opacity duration-200 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
              <button
                onClick={onCopy}
                className="flex items-center gap-1 rounded-full px-2 py-1.5 text-[11px] text-white/45 transition hover:bg-white/8 hover:text-white/80"
                aria-label="复制这条回复"
              >
                {copied ? <IconCheck className="h-3 w-3" /> : <IconCopy className="h-3 w-3" />}
                <span className="hidden sm:inline">{copied ? "已复制" : "复制"}</span>
              </button>
              <button
                onClick={() => onSpeak(turn.content, speaking ? null : index)}
                className={`flex items-center gap-1 rounded-full px-2 py-1.5 text-[11px] transition hover:bg-white/8 ${
                  speaking ? "text-teal-200/90" : "text-white/45 hover:text-white/80"
                }`}
                aria-label={speaking ? "停止朗读" : "读给我听"}
              >
                <IconVolume className="h-3 w-3" />
                <span className="hidden sm:inline">{speaking ? "停止" : "朗读"}</span>
              </button>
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
  onStateChange,
  onError,
}: Props) {
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [source, setSource] = useState<string | null>(null);
  const [showJump, setShowJump] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fullRef = useRef("");
  const stickRef = useRef(true);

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
  }, []);

  const useStarter = useCallback(
    (text: string) => {
      setInput(text);
      focusInput();
    },
    [focusInput],
  );

  async function send() {
    const message = input.trim();
    if (!message || streaming) return;
    setInput("");
    onUserTurn(message);
    setStreaming(true);
    setSource(null);
    fullRef.current = "";
    pendingRef.current = null;
    onStateChange("thinking");
    stickRef.current = true;

    const ac = new AbortController();
    abortRef.current = ac;

    // 闭包里的 turns 尚不含本条消息，正好作为历史上下文
    try {
      await chatStream(
        message,
        turns,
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
            onAssistantDone(info.text || fullRef.current, info.source, info.care ?? null);
            setStreaming(false);
            onStateChange("idle");
          },
          onError: (err) => {
            flushDelta();
            onError(err.message);
            setStreaming(false);
            onStateChange("idle");
          },
        },
        ac.signal,
      );
    } catch {
      // 用户中止 / 流读取中断：错误已由 onError 或中止语义处理，这里只负责复位
    } finally {
      // 正常结束 / 用户中止 / 读取报错都要落盘已收到的增量并复位状态
      flushDelta();
      setStreaming(false);
      onStateChange("idle");
    }
  }

  const last = turns[turns.length - 1];
  const awaiting = streaming && (!last || last.role === "user");
  const nearLimit = input.length > MAX_LEN - 800;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* 消息区 */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD;
          stickRef.current = atBottom;
          setShowJump(!atBottom);
        }}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="对话记录"
        className="min-h-0 flex-1 overflow-y-auto px-5"
      >
        <div
          className={`mx-auto flex max-w-2xl flex-col gap-5 pb-4 ${
            turns.length === 0 && !streaming ? "min-h-full justify-center" : ""
          }`}
        >
          {turns.length === 0 && !streaming && (
            <div className="fadein flex flex-col items-center gap-6 text-center">
              <div>
                <p className="font-serif text-[19px] tracking-wide text-white/85">今晚想从哪儿说起？</p>
                <p className="mt-2 text-[13px] leading-6 text-white/42">
                  不用组织语言，也不用讲得清楚。想到哪儿，说到哪儿。
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {STARTERS.map((s) => (
                  <button
                    key={s}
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
              speaking={speakingIndex === i}
              streaming={streaming && i === turns.length - 1 && t.role === "assistant"}
              onSpeak={onSpeak}
              onContinue={focusInput}
            />
          ))}

          {/* 首字未到：让"空等"有形状 */}
          {awaiting && (
            <div className="rise flex items-center gap-2.5" aria-label="微光正在思考">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-teal-300/70 shadow-[0_0_8px_rgba(94,200,220,.8)]" />
              <span className="flex items-center gap-1 text-[12.5px] text-white/40">
                正在想
                <span className="thinking-dot" />
                <span className="thinking-dot" style={{ animationDelay: "0.18s" }} />
                <span className="thinking-dot" style={{ animationDelay: "0.36s" }} />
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
            onClick={jumpToLatest}
            className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-white/12 bg-[#151922]/92 px-3 py-1.5 text-[11.5px] text-white/65 shadow-lg backdrop-blur transition hover:bg-[#1b2029] hover:text-white/90"
          >
            <IconArrowDown className="h-3.5 w-3.5" />
            回到最新
          </button>
        </div>
      )}

      {/* 输入区 */}
      <div className="px-4 pt-2 pb-safe sm:px-5">
        <div className="mx-auto max-w-2xl">
          <div className="flex items-end gap-2">
            <div className="relative w-full">
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onFocus={() => onStateChange("listening")}
                onBlur={() => onStateChange("idle")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
                rows={1}
                maxLength={MAX_LEN}
                aria-label="输入想说的话"
                placeholder="说点什么…"
                className="max-h-40 min-h-[52px] w-full resize-none rounded-[26px] border border-white/10 bg-white/[0.04] px-5 py-3.5 text-[14.5px] leading-6 text-white/90 outline-none transition-colors placeholder:text-white/35 focus:border-teal-200/35 focus:bg-white/[0.055]"
              />
            </div>
            <button
              onClick={streaming ? () => abortRef.current?.abort() : send}
              disabled={!streaming && !input.trim()}
              className={`grid h-[52px] w-[52px] shrink-0 place-items-center rounded-full transition ${
                streaming
                  ? "border border-white/15 bg-white/10 text-white/80 hover:bg-white/15"
                  : "bg-white/90 text-[#0b0d12] hover:bg-white disabled:opacity-25"
              }`}
              aria-label={streaming ? "停止生成" : "发送"}
            >
              {streaming ? (
                <span className="block h-3 w-3 rounded-[3px] bg-current" />
              ) : (
                <svg viewBox="0 0 24 24" className="h-5 w-5 fill-none stroke-current stroke-2" aria-hidden="true">
                  <path d="M12 19V5M5 12l7-7 7 7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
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
        </div>
      </div>
    </div>
  );
}
