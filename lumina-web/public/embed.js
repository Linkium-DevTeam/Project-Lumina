/**
 * 微光 Lumina 嵌入加载器。
 *
 * 用法（宿主页面一行）：
 *   <script src="https://你的-lumina-域名/embed.js"
 *           data-config="emb_xxxxxxxx"
 *           data-side="right"
 *           defer></script>
 *
 * 参数：
 *   data-config  必填。嵌入预设 ID（站点主在 Lumina 服务端用管理 API 创建）
 *   data-server  选填。Lumina 服务地址，默认取本脚本所在域名
 *   data-side    选填。left / right（默认 right）
 *
 * 实现形态：注入一个 iframe 指向 Lumina 的 /embed.html。
 * 收起时 iframe 只有气泡大小（88×88），展开后通过 postMessage 调整尺寸，
 * 不遮挡宿主页面的其余区域；所有 UI 与请求都在 Lumina 域内完成。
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
  if (!configId) {
    console.warn("[lumina] 缺少 data-config（嵌入预设 ID），组件未加载");
    return;
  }

  var OPEN_W = 404;
  var OPEN_H = 668;
  var BUBBLE = 88;

  var iframe = document.createElement("iframe");
  iframe.title = "微光 Lumina";
  iframe.setAttribute("allow", "microphone; clipboard-write");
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
