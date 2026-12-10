/* terminal 入口 — 挂载复刻终端到 #terminal-root */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TerminalProvider } from "./store/terminal";
import { TerminalShell } from "./layout/TerminalShell";
// G13: JetBrains Mono 本地化（@fontsource，SIL OFL 1.1），离线可用，不依赖 Google Fonts CDN
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/600.css";
import "@fontsource/jetbrains-mono/700.css";
import "./styles/terminal.css";

const el = document.getElementById("terminal-root");
// 通过 URL hash 切换数据模式：#real → 对接 JEV 真实 paper 后端；默认 → DEMO fixture
const useReal = window.location.hash === "#real" || window.location.search.includes("mode=real");

if (el) {
  createRoot(el).render(
    <StrictMode>
      <TerminalProvider useReal={useReal} pollMs={1000}>
        <TerminalShell />
      </TerminalProvider>
    </StrictMode>,
  );
}
