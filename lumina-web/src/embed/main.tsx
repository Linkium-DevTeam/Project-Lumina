import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import EmbedApp from "./EmbedApp.js";
import "./embed.css";

createRoot(document.getElementById("embed")!).render(
  <StrictMode>
    <EmbedApp />
  </StrictMode>,
);
