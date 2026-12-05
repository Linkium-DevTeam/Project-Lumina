import { useCallback, useEffect, useRef, useState } from "react";
import type { OrbState } from "../soul/orb.js";
import { api, store, type CareInfo, type ChatTurn, type Mood, type UsageInfo } from "./api.js";
import { speak, stopSpeaking, type SpeakHandle } from "./speech.js";

export interface MoodMark extends Mood {
  at: string;
}

/**
 * 主站与嵌入件共用的「一轮对话」状态机：消息列表、流式回调、心情、朗读。
 *
 * 早先这两端各写了一份几乎相同的回调，已经漂移过一次（嵌入件漏清 streamCare）。
 * 差异项一律走 options，不要在这里 if (宿主是嵌入件)。
 */
export interface ChatThreadOptions {
  /** 允许调用服务端 TTS（主站有该设置项；嵌入件只用浏览器语音） */
  serverTts?: boolean;
  /** 记录心情轨迹（主站光球下方的 MoodStrip 需要；嵌入件不记录） */
  trackMarks?: boolean;
  /** 朗读到词边界（主站用来让光球脉动） */
  onSpeakBoundary?: () => void;
  /** 一轮回复正常结束（嵌入件用来点亮未读角标） */
  onFinished?: (text: string) => void;
  /** 这一轮的来源是互助池（主站给一句提示） */
  onPoolSource?: () => void;
  /** 出错提示（主站 toast；嵌入件静默） */
  onError?: (msg: string) => void;
  /** 当前是否允许自动朗读（嵌入件收起时不要出声） */
  canAutoRead?: () => boolean;
}

/** 与 ChatView 的 props 同名同形，便于整包展开传入。 */
export interface ChatThreadHandlers {
  onSpeak: (text: string, index: number | null) => void;
  onUserTurn: (content: string) => void;
  onAssistantDelta: (chunk: string, full: string) => void;
  onAssistantMood: (mood: Mood | null) => void;
  onAssistantCare: (care: CareInfo | null) => void;
  onAssistantDone: (
    finalText: string,
    source: string | null,
    care: CareInfo | null,
    usage: UsageInfo | null,
  ) => void;
  onRegenerateStart: () => void;
  onEditLastUser: (text: string) => void;
  onStateChange: (s: OrbState) => void;
  onError: (msg: string) => void;
}

export function useChatThread(options: ChatThreadOptions = {}) {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [mood, setMood] = useState<Mood | null>(null);
  const [marks, setMarks] = useState<MoodMark[]>([]);
  const [care, setCare] = useState<CareInfo | null>(null);
  const [orbState, setOrbState] = useState<OrbState>("idle");
  const [speakingIndex, setSpeakingIndex] = useState<number | null>(null);

  const speakHandleRef = useRef<SpeakHandle | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const pendingAutoReadRef = useRef<string | null>(null);

  // options 每次渲染都是新对象字面量：用 ref 取最新值，保证下面所有回调引用稳定
  //（ChatView 的 MemoTurn 是 memo 组件，回调抖动会让它整体重渲染）
  const optsRef = useRef(options);
  optsRef.current = options;

  /** 停掉服务端音频、回收 objectURL，并中止在途 TTS 请求。 */
  const stopAudio = useCallback(() => {
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
  }, []);

  const settleSpeak = useCallback(() => {
    setSpeakingIndex(null);
    setOrbState((s) => (s === "speaking" ? "idle" : s));
  }, []);

  const startSpeak = useCallback(
    (text: string, index: number) => {
      stopAudio();
      stopSpeaking();
      speakHandleRef.current?.stop();
      speakHandleRef.current = null;
      setSpeakingIndex(index);
      setOrbState("speaking");

      const browserSpeak = () => {
        speakHandleRef.current = speak(text, {
          voiceURI: store.voiceURI || undefined,
          rate: store.voiceRate,
          onBoundary: () => optsRef.current.onSpeakBoundary?.(),
          onEnd: settleSpeak,
        });
      };

      if (optsRef.current.serverTts && store.voiceMode === "server") {
        const ac = new AbortController();
        ttsAbortRef.current = ac;
        api
          .tts(text, { signal: ac.signal })
          .then((blob) => {
            // 已被新一次朗读 / 停止操作取消：丢弃过期响应，不播放
            if (ac.signal.aborted) return;
            ttsAbortRef.current = null;
            const url = URL.createObjectURL(blob);
            audioUrlRef.current = url;
            const audio = new Audio(url);
            audioRef.current = audio;
            let finished = false;
            const finish = () => {
              if (finished) return;
              // 已被下一次朗读 / 停止接管：URL 与状态都已由 stopAudio 处理
              if (audioRef.current !== audio) return;
              finished = true;
              audioRef.current = null;
              if (audioUrlRef.current === url) {
                URL.revokeObjectURL(url);
                audioUrlRef.current = null;
              }
              settleSpeak();
            };
            audio.onended = finish;
            audio.onerror = finish;
            void audio.play().catch(finish);
          })
          .catch((e) => {
            if (ac.signal.aborted) return;
            ttsAbortRef.current = null;
            optsRef.current.onError?.(
              `${e instanceof Error ? e.message : "语音合成失败"}，改用浏览器语音`,
            );
            browserSpeak();
          });
        return;
      }

      browserSpeak();
    },
    [settleSpeak, stopAudio],
  );

  /** 统一停止：音频、浏览器语音、朗读态与光球状态一起复位。 */
  const stopAll = useCallback(() => {
    stopAudio();
    stopSpeaking();
    speakHandleRef.current?.stop();
    speakHandleRef.current = null;
    setSpeakingIndex(null);
    setOrbState((s) => (s === "speaking" ? "idle" : s));
  }, [stopAudio]);

  const onSpeak = useCallback(
    (text: string, index: number | null) => {
      if (index === null) {
        stopAll();
        return;
      }
      startSpeak(text, index);
    },
    [startSpeak, stopAll],
  );

  // 卸载时回收 objectURL / 中止 TTS
  useEffect(() => stopAudio, [stopAudio]);

  // 自动朗读：done 带回的文本与最新一条助手消息对上时才朗读，避免循环
  useEffect(() => {
    const pending = pendingAutoReadRef.current;
    if (!pending) return;
    const last = turns.at(-1);
    if (last?.role === "assistant" && last.content === pending) {
      pendingAutoReadRef.current = null;
      if (optsRef.current.canAutoRead?.() === false) return;
      startSpeak(last.content, turns.length - 1);
    }
  }, [turns, startSpeak]);

  const onUserTurn = useCallback((content: string) => {
    setCare(null);
    setTurns((ts) => [...ts, { role: "user", content }]);
  }, []);

  const onAssistantDelta = useCallback((_chunk: string, full: string) => {
    setTurns((ts) => {
      const lastTs = ts.at(-1);
      if (lastTs?.role === "assistant") {
        return ts.with(-1, { ...lastTs, content: full });
      }
      return [...ts, { role: "assistant", content: full }];
    });
  }, []);

  const onAssistantMood = useCallback((m: Mood | null) => {
    if (!m) return;
    setMood(m);
    if (optsRef.current.trackMarks !== false) {
      setMarks((ms) => [...ms.slice(-23), { ...m, at: new Date().toISOString() }]);
    }
  }, []);

  const onAssistantCare = useCallback((c: CareInfo | null) => {
    setCare(c);
  }, []);

  const onAssistantDone = useCallback(
    (finalText: string, source: string | null, c: CareInfo | null, usage: UsageInfo | null) => {
      setTurns((ts) => {
        const lastTs = ts.at(-1);
        if (lastTs?.role === "assistant") {
          return ts.with(-1, { role: "assistant", content: finalText, care: c, usage });
        }
        return ts;
      });
      // 卡片随消息落库展示；清掉流式态的卡避免重复
      setCare(null);
      if (c?.level === "urgent") setMood((m) => m ?? { emotion: "sad", intensity: 0.8 });
      if (store.autoRead) pendingAutoReadRef.current = finalText;
      if (source === "pool") optsRef.current.onPoolSource?.();
      optsRef.current.onFinished?.(finalText);
    },
    [],
  );

  /** 重新生成：先把旧回复从界面上撤掉（服务端会按落库记录重建上下文） */
  const onRegenerateStart = useCallback(() => {
    setCare(null);
    stopAll();
    setTurns((ts) => {
      const next = [...ts];
      while (next.length > 0 && next[next.length - 1]!.role === "assistant") next.pop();
      return next;
    });
  }, [stopAll]);

  /** 编辑上一条提问：替换文本并丢掉其后的旧回复 */
  const onEditLastUser = useCallback(
    (text: string) => {
      setCare(null);
      stopAll();
      setTurns((ts) => {
        let i = ts.length - 1;
        while (i >= 0 && ts[i]!.role === "assistant") i--;
        if (i < 0) return ts;
        const next = ts.slice(0, i);
        next.push({ role: "user", content: text });
        return next;
      });
    },
    [stopAll],
  );

  const onStateChange = useCallback((s: OrbState) => setOrbState(s), []);

  const onError = useCallback((msg: string) => {
    optsRef.current.onError?.(msg);
  }, []);

  /** 清空当前会话（"新的开始"）：消息、心情轨迹、流式卡一起复位。 */
  const resetThread = useCallback(() => {
    setTurns([]);
    setMarks([]);
    setCare(null);
  }, []);

  const handlers: ChatThreadHandlers = {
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
  };

  return {
    turns,
    setTurns,
    mood,
    setMood,
    marks,
    setMarks,
    care,
    setCare,
    orbState,
    setOrbState,
    speakingIndex,
    stopAll,
    resetThread,
    handlers,
  };
}
