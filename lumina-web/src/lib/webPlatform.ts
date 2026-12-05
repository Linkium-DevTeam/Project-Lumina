/**
 * 现代 Web 平台能力与渐进增强工具集。
 * 遵循 modern-web-guidance 指南：能力检测 + 优雅降级，不引入额外依赖。
 */

/** Safari WebKit bug 165004：compositionend 早于确认 Enter 的 keydown 派发，需叠加 keyCode === 229 检测。 */
export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/** 探测浏览器是否真正支持 display 的离散过渡（Firefox 129+ 可解析但未真正过渡 display）。 */
let cachedDisplayTransition: boolean | undefined;
export function canTransitionDisplay(): boolean {
  if (cachedDisplayTransition !== undefined) return cachedDisplayTransition;
  if (typeof window === "undefined" || !window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = "none";
  cachedDisplayTransition = getComputedStyle(probe).display === "block";
  probe.remove();
  return cachedDisplayTransition;
}

/** 顶部图层元素（<dialog> / [popover]）是否支持原生纯 CSS 退场过渡。 */
export function supportsTopLayerExit(): boolean {
  return typeof window !== "undefined" && Boolean(window.CSS?.supports?.("overlay", "auto")) && canTransitionDisplay();
}

/**
 * 关闭顶层 <dialog> 或 [popover]：
 * 支持 overlay + 离散 display 过渡时直接关闭；否则通过 data-closing 等待退场动画后再关闭。
 */
export async function closeTopLayer(element: HTMLElement): Promise<void> {
  if (!supportsTopLayerExit()) {
    element.setAttribute("data-closing", "");
    const animations = element.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise<void>((resolve) => setTimeout(resolve, 600)),
      ]);
    }
    if (!element.hasAttribute("data-closing")) return;
    element.removeAttribute("data-closing");
  }

  if (element instanceof HTMLDialogElement) {
    if (element.open) element.close();
  } else if (typeof element.hidePopover === "function") {
    try {
      element.hidePopover();
    } catch {
      // 已处于关闭态时忽略
    }
  }
}

/** 原生 <input type="checkbox" switch> 支持探测（目前仅 Safari 17.4+）。 */
export const NATIVE_SWITCH_SUPPORTED =
  typeof HTMLInputElement !== "undefined" && "switch" in HTMLInputElement.prototype;

/** 原生 Popover API 支持探测。 */
export const NATIVE_POPOVER_SUPPORTED =
  typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");

/** 探测浏览器是否原生支持 popover="hint"（不支持时降级为 "manual"，toggletip 需在 beforetoggle 切为 "auto"）。 */
let cachedHintPopoverSupported: boolean | undefined;
export function supportsHintPopover(): boolean {
  if (cachedHintPopoverSupported !== undefined) return cachedHintPopoverSupported;
  if (typeof document === "undefined" || !NATIVE_POPOVER_SUPPORTED) {
    cachedHintPopoverSupported = false;
    return false;
  }
  const probe = document.createElement("div") as HTMLElement & { popover?: string };
  probe.popover = "hint";
  cachedHintPopoverSupported = probe.popover === "hint";
  return cachedHintPopoverSupported;
}

/**
 * 剪贴板写入：优先 Async Clipboard API，非安全上下文 / 嵌入式第三方站点降级到 execCommand，
 * 并在降级时恢复原有焦点，避免焦点跳丢。
 */
function legacyCopy(text: string): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = Object.assign(document.createElement("textarea"), { value: text });
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 权限被拒或非安全上下文，走降级路径
  }
  return legacyCopy(text);
}

/** VoiceOver 对同一 live region 连续相同文本会静默跳过，附加不可见 NBSP 强制播报。 */
let lastCopyAnnouncement = "";
export function nextDistinctAnnouncement(message: string): string {
  const result = message === lastCopyAnnouncement ? `${message}\u00A0` : message;
  lastCopyAnnouncement = result;
  return result;
}

/** 使用原生 ariaNotify() 播报通知；不支持时返回 false，由调用方回退到 ARIA live region。 */
export function tryAriaNotify(message: string): boolean {
  const doc = document as Document & { ariaNotify?: (msg: string, opts?: { priority?: string }) => void };
  if (typeof doc.ariaNotify === "function") {
    doc.ariaNotify(message);
    return true;
  }
  return false;
}

/** Origin API 类型（Chrome 145+ / Safari 26.5+，尚未进入旧版 lib.dom.d.ts）。 */
interface WebOrigin {
  readonly opaque: boolean;
  isSameOrigin(other: WebOrigin): boolean;
  isSameSite(other: WebOrigin): boolean;
}
interface WebOriginConstructor {
  new (): WebOrigin;
  from(value: unknown): WebOrigin;
}

/**
 * 校验并规范化外部传入的 http(s) origin（如 embed 的 ?origin= 参数）：
 * 拒绝 "*"、"null"、非 http(s) 协议与不透明源。
 */
export function parseTrustedHttpOrigin(candidate: string): string | null {
  if (!candidate || candidate === "*" || candidate === "null") return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.origin === "null") return null;
    const OriginCtor = (globalThis as unknown as { Origin?: WebOriginConstructor }).Origin;
    if (OriginCtor) {
      const originObj = OriginCtor.from(url);
      if (originObj.opaque) return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}
