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
 * bubble：注入 iframe，收起时 88×88 气泡、展开 404×668 面板（postMessage 切换）。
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
      "position:fixed;bottom:16px;" + side + ":16px;z-index:2147483000;line-height:0;";
    var shadow = host.attachShadow({ mode: "open" });

    // 样式是静态字符串，可安全用 textContent；label 来自 data-label，必须走 textContent，
    // 绝不可拼进 innerHTML（宿主属性可控 = XSS 注入点）
    var style = document.createElement("style");
    style.textContent =
      '.lumi-btn{display:inline-flex;align-items:center;gap:7px;padding:9px 16px;border:1px solid rgba(255,255,255,.12);' +
      'border-radius:19px;background:#0f1218;cursor:pointer;font:500 13px/1 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;' +
      'color:rgba(255,255,255,.85);box-shadow:0 6px 22px rgba(0,0,0,.35);transition:transform .18s ease,box-shadow .18s ease;}' +
      '.lumi-btn:hover{transform:translateY(-2px);box-shadow:0 10px 30px rgba(78,143,168,.45);}' +
      '.lumi-dot{width:11px;height:11px;border-radius:50%;' +
      'background:radial-gradient(circle at 38% 32%,rgba(255,255,255,.95) 0%,#5ea3ba 42%,rgba(11,13,18,.9) 100%);' +
      'box-shadow:0 0 9px rgba(94,163,186,.85);animation:lumi-breathe 4.6s ease-in-out infinite;}' +
      '@keyframes lumi-breathe{0%,100%{transform:scale(.9);opacity:.85}50%{transform:scale(1.12);opacity:1}}';

    var badgeBtn = document.createElement("button");
    badgeBtn.className = "lumi-btn";
    badgeBtn.setAttribute("aria-label", "和微光说说话");

    var dot = document.createElement("span");
    dot.className = "lumi-dot";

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
      window.open(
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
    });
    document.body.appendChild(host);
    return;
  }

  // ── bubble 模式：iframe 气泡 ↔ 面板 ──
  var OPEN_W = 404;
  var OPEN_H = 668;
  var BUBBLE = 88;

  var iframe = document.createElement("iframe");
  iframe.title = "微光 Lumina";
  iframe.style.border = "0";
  iframe.style.position = "fixed";
  iframe.style.bottom = "16px";
  iframe.style[side] = "16px";
  iframe.style.width = BUBBLE + "px";
  iframe.style.height = BUBBLE + "px";
  iframe.style.maxHeight = "calc(100vh - 24px)";
  iframe.style.zIndex = "2147483000";
  // 不赌宿主环境的 iframe 透明支持：直接给深色底 + 圆角裁剪，
  // 收起态是一枚深色圆形气泡卡片，展开态是圆角面板。
  iframe.style.background = "#0b0d12";
  iframe.style.borderRadius = BUBBLE / 2 + "px";
  iframe.style.boxShadow = "0 10px 34px rgba(0,0,0,.4)";
  iframe.style.colorScheme = "dark";
  // 注意：不要给 iframe 尺寸加 CSS transition——部分 WebView 会把布局冻结在起始值
  iframe.src =
    server +
    "/embed.html?config=" +
    encodeURIComponent(configId) +
    "&side=" +
    side +
    "&origin=" +
    encodeURIComponent(location.origin);
  document.body.appendChild(iframe);

  var setOpen = function (open) {
    iframe.style.width = (open ? OPEN_W : BUBBLE) + "px";
    iframe.style.height = (open ? Math.min(OPEN_H, window.innerHeight - 24) : BUBBLE) + "px";
    iframe.style.borderRadius = (open ? 20 : BUBBLE / 2) + "px";
  };

  window.addEventListener("message", function (ev) {
    // 只接受自家 iframe 发来的消息（比 origin 比对更精确，避免大小写/尾斜杠差异）
    if (ev.source !== iframe.contentWindow) return;
    var data = ev.data || {};
    if (data.type === "lumina:resize") setOpen(!!data.open);
  });

  window.addEventListener("resize", function () {
    if (parseInt(iframe.style.height, 10) > BUBBLE) {
      iframe.style.height = Math.min(OPEN_H, window.innerHeight - 24) + "px";
    }
  });
})();
