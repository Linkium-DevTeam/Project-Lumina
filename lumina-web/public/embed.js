/**
 * 微光 Lumina 嵌入加载器。
 *
 * 用法（宿主页面一行）：
 *   <script src="https://你的-lumina-域名/embed.js"
 *           data-config="emb_xxxxxxxx"
 *           data-mode="bubble"   ← 或 "badge"（仅一枚小按钮，点击弹出独立聊天小窗）
 *           data-side="right"
 *           defer></script>
 *
 * 参数：
 *   data-config  必填。嵌入预设 ID（站点主在 Lumina 服务端创建，匿名临时预设亦可）
 *   data-server  选填。Lumina 服务地址，默认取本脚本所在域名
 *   data-side    选填。left / right（默认 right）
 *   data-label   选填。badge 模式按钮文字（默认「微光」）
 *   data-mode    选填。bubble（默认，iframe 气泡）/ badge（纯按钮 + 弹窗）
 *
 * bubble：注入 iframe，收起时 88×88 气泡、展开为面板（postMessage 切换）。
 *         窄屏（<480px）展开时自动占满可视区，避免面板溢出屏幕。
 * badge ：页面上只有一枚 shadow DOM 胶囊按钮，零 iframe；点击弹出独立聊天小窗，
 *         不占宿主页面任何空间，弹窗内的身份与历史按宿主站点隔离存储。
 */
(function () {
  "use strict";

  var script =
    document.currentScript ||
    (function () {
      var all = document.getElementsByTagName("script");
      for (var i = all.length - 1; i >= 0; i--) {
        if (all[i].src && all[i].src.indexOf("/embed.js") >= 0) return all[i];
      }
      return null;
    })();
  if (!script) return;

  var attr = function (name, fallback) {
    var v = script.getAttribute("data-" + name);
    return v || fallback;
  };

  var server = (attr("server", "") || script.src.replace(/\/embed\.js.*$/, "")).replace(/\/+$/, "");
  var configId = attr("config", "");
  var side = attr("side", "right") === "left" ? "left" : "right";
  var mode = attr("mode", "bubble") === "badge" ? "badge" : "bubble";
  if (!configId) {
    console.warn("[lumina] 缺少 data-config（嵌入预设 ID），组件未加载");
    return;
  }

  var reduced =
    typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  function popupUrl() {
    return (
      server +
      "/embed.html?config=" +
      encodeURIComponent(configId) +
      "&mode=popup&site=" +
      encodeURIComponent(location.origin)
    );
  }

  // ── badge 模式：纯 DOM 胶囊按钮，点击弹出独立小窗 ──
  if (mode === "badge") {
    var host = document.createElement("div");
    host.style.cssText =
      "position:fixed;bottom:calc(16px + env(safe-area-inset-bottom,0px));" +
      side +
      ":16px;z-index:2147483000;line-height:0;";
    var shadow = host.attachShadow({ mode: "open" });

    // 样式是静态字符串，可安全用 textContent；label 来自 data-label，必须走 textContent，
    // 绝不可拼进 innerHTML（宿主属性可控 = XSS 注入点）
    var style = document.createElement("style");
    style.textContent =
      '.lumi-btn{display:inline-flex;align-items:center;gap:7px;padding:9px 16px;border:1px solid rgba(255,255,255,.12);' +
      'border-radius:19px;background:#0f1218;cursor:pointer;font:500 13px/1 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;' +
      'color:rgba(255,255,255,.85);box-shadow:0 6px 22px rgba(0,0,0,.35);}' +
      '.lumi-btn:hover{box-shadow:0 10px 30px rgba(78,143,168,.45);}' +
      '.lumi-btn:focus-visible{outline:2px solid #5ea3ba;outline-offset:3px;}' +
      '.lumi-dot{width:11px;height:11px;border-radius:50%;' +
      'background:radial-gradient(circle at 38% 32%,rgba(255,255,255,.95) 0%,#5ea3ba 42%,rgba(11,13,18,.9) 100%);' +
      'box-shadow:0 0 9px rgba(94,163,186,.85);}' +
      '@keyframes lumi-breathe{0%,100%{scale:.9;opacity:.85}50%{scale:1.12;opacity:1}}' +
      '@media (prefers-reduced-motion: no-preference){' +
      '.lumi-btn{transition:translate .18s ease,box-shadow .18s ease;}' +
      '.lumi-btn:hover{translate:0 -2px;}' +
      '.lumi-dot{animation:lumi-breathe 4.6s ease-in-out infinite;}}';

    var badgeBtn = document.createElement("button");
    badgeBtn.className = "lumi-btn";
    badgeBtn.type = "button";
    badgeBtn.setAttribute("aria-label", "和微光说说话");
    badgeBtn.setAttribute("aria-haspopup", "dialog");

    var dot = document.createElement("span");
    dot.className = "lumi-dot";
    dot.setAttribute("aria-hidden", "true");

    var labelSpan = document.createElement("span");
    labelSpan.textContent = attr("label", "微光");

    badgeBtn.appendChild(dot);
    badgeBtn.appendChild(labelSpan);
    shadow.appendChild(style);
    shadow.appendChild(badgeBtn);

    badgeBtn.addEventListener("click", function () {
      var w = 432;
      var h = 742;
      var left = Math.max(8, (window.innerWidth - w) / 2) + (side === "left" ? -160 : 160);
      var top = Math.max(8, (window.innerHeight - h) / 2);
      var win = window.open(
        popupUrl(),
        "lumina-chat",
        "popup=yes,width=" +
          w +
          ",height=" +
          h +
          ",left=" +
          Math.round(left) +
          ",top=" +
          Math.round(top),
      );
      // 被弹窗拦截时退化为新标签页打开，别让点击毫无反应
      if (!win) window.open(popupUrl(), "_blank", "noopener");
    });
    document.body.appendChild(host);
    return;
  }

  // ── bubble 模式：iframe 气泡 ↔ 面板 ──
  var OPEN_W = 404;
  var OPEN_H = 668;
  var BUBBLE = 88;
  var NARROW = 480;

  // 加载指示：iframe 内容到达前给一点呼吸光，避免"点开一片黑"
  var style2 = document.createElement("style");
  style2.textContent =
    "@keyframes lumi-frame-pulse{0%,100%{box-shadow:0 10px 34px rgba(0,0,0,.4)}" +
    "50%{box-shadow:0 10px 34px rgba(0,0,0,.4),0 0 0 5px rgba(94,163,186,.10)}}" +
    "@media (prefers-reduced-motion: no-preference){.lumi-frame-loading{animation:lumi-frame-pulse 2.2s ease-in-out infinite}}";
  document.head.appendChild(style2);

  var iframe = document.createElement("iframe");
  iframe.title = "微光 Lumina";
  iframe.setAttribute("allow", "clipboard-write");
  iframe.style.border = "0";
  iframe.style.position = "fixed";
  iframe.style.bottom = "calc(16px + env(safe-area-inset-bottom,0px))";
  iframe.style[side] = "16px";
  iframe.style.zIndex = "2147483000";
  // 不赌宿主环境的 iframe 透明支持：直接给深色底 + 圆角裁剪，
  // 收起态是一枚深色圆形气泡卡片，展开态是圆角面板。
  iframe.style.background = "#0b0d12";
  iframe.style.borderRadius = BUBBLE / 2 + "px";
  iframe.style.boxShadow = "0 10px 34px rgba(0,0,0,.4)";
  iframe.style.colorScheme = "dark";
  iframe.style.transition = "border-radius .2s ease";
  if (!reduced) iframe.className = "lumi-frame-loading";
  // 注意：不要给 iframe 尺寸加 CSS transition——部分 WebView 会把布局冻结在起始值
  iframe.src =
    server +
    "/embed.html?config=" +
    encodeURIComponent(configId) +
    "&side=" +
    side +
    "&origin=" +
    encodeURIComponent(location.origin);
  iframe.addEventListener("load", function () {
    iframe.className = "";
  });
  document.body.appendChild(iframe);

  /** 当前尺寸按视口计算：窄屏展开时铺满可视区，避免面板溢出屏幕。 */
  function layout(open) {
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var margin = vw < NARROW ? 12 : 16;
    if (!open) return { w: BUBBLE, h: BUBBLE, r: BUBBLE / 2, m: margin };
    return {
      w: Math.min(OPEN_W, vw - margin * 2),
      h: Math.min(OPEN_H, vh - margin * 2),
      r: 20,
      m: margin,
    };
  }

  var isOpen = false;
  function apply(open) {
    isOpen = open;
    var box = layout(open);
    iframe.style.width = box.w + "px";
    iframe.style.height = box.h + "px";
    iframe.style.borderRadius = box.r + "px";
    iframe.style.bottom = "calc(" + box.m + "px + env(safe-area-inset-bottom,0px))";
    iframe.style[side] = box.m + "px";
    iframe.style.boxShadow = open
      ? "0 18px 52px rgba(0,0,0,.55)"
      : "0 10px 34px rgba(0,0,0,.4)";
  }
  apply(false);

  /** 校验 postMessage 发送方与 server 同源（优先 Origin API，降级到 URL 解析并拒绝 "null"）。 */
  function isTrustedServerMessage(ev) {
    try {
      if ("Origin" in globalThis && typeof globalThis.Origin.from === "function") {
        var senderOrigin;
        try {
          senderOrigin = globalThis.Origin.from(ev);
        } catch (_e) {
          senderOrigin = globalThis.Origin.from(ev.origin);
        }
        return senderOrigin.isSameOrigin(globalThis.Origin.from(server));
      }
      var candidateUrl = new URL(ev.origin);
      var trustedUrl = new URL(server);
      return candidateUrl.origin !== "null" && candidateUrl.origin === trustedUrl.origin;
    } catch (_e) {
      return false;
    }
  }

  window.addEventListener("message", function (ev) {
    // 同时校验窗口引用与同源身份（避免仅靠字符串比较或误放行不透明 "null" 源）
    if (ev.source !== iframe.contentWindow) return;
    if (!isTrustedServerMessage(ev)) return;
    var data = ev.data || {};
    if (data.type === "lumina:resize") apply(!!data.open);
  });

  // 视口变化：保持与当前开合状态一致（手机旋转、地址栏收起）
  window.addEventListener("resize", function () {
    apply(isOpen);
  });

  // 宿主页上按 Esc 收起面板（焦点在 iframe 内时由 iframe 自己处理）
  window.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" && isOpen) apply(false);
  });

  // 提供给宿主站点的可选 API：LuminaEmbed.open() / .close() / .toggle()
  window.LuminaEmbed = {
    open: function () {
      apply(true);
    },
    close: function () {
      apply(false);
    },
    toggle: function () {
      apply(!isOpen);
    },
    isOpen: function () {
      return isOpen;
    },
  };
})();
