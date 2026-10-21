import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import EmbedApp from "./EmbedApp.js";
import { store } from "../lib/api.js";
import "./embed.css";

// popup 模式（badge 弹出的顶层窗口）按宿主站点隔离身份与历史
const site = new URLSearchParams(location.search).get("site");
if (site) store.setNamespace(site);

createRoot(document.getElementById("embed")!).render(
  <StrictMode>
    <EmbedApp />
  </StrictMode>,
);
