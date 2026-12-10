/* TerminalShell — 组织 15 个区域 + 等比缩放适配视口 */
import { memo, useEffect, useRef, useState } from "react";
import { Header } from "../panels/Header";
import { MarketTicker } from "../panels/MarketTicker";
import { WalletPanel } from "../panels/WalletPanel";
import { EntanglementMap } from "../panels/EntanglementMap";
import { EdgeOscillator } from "../panels/EdgeOscillator";
import { ExitSimulator } from "../panels/ExitSimulator";
import { FairPTorus } from "../three/FairPTorus";
import { TorusAuxCharts } from "../panels/TorusAuxCharts";
import { ScoreLadder } from "../panels/ScoreLadder";
import { QuantMetrics } from "../panels/QuantMetrics";
import { ScoreMix } from "../panels/ScoreMix";
import { MatchRiver } from "../panels/MatchRiver";
import { TradeTape } from "../panels/TradeTape";
import { AgentLog } from "../panels/AgentLog";
import { StatusBar } from "../panels/StatusBar";

const REF_W = 512;
const REF_H = 632;

function useFitScale() {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const compute = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const s = Math.min(vw / REF_W, vh / REF_H);
      setScale(Math.max(s, 0.1));
    };
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, []);
  return scale;
}

export const TerminalShell = memo(function TerminalShell() {
  const scale = useFitScale();

  return (
    <div className="terminal-shell">
      <div
        className="terminal-canvas"
        style={{ transform: `scale(${scale})` }}
      >
        <Header />
        <MarketTicker />

        {/* 左栏第一行：wallet(130) + entanglement(128) */}
        <WalletPanel />
        <EntanglementMap />

        {/* 右栏第一行：edge(78) + exit(79)，用嵌套 flex 叠放 */}
        <div className="area-edge" style={{ display: "flex", flexDirection: "column" }}>
          <EdgeOscillator />
          <ExitSimulator />
        </div>

        {/* 左栏第二行：torus(258×232) */}
        <FairPTorus />

        {/* 左栏第三行：aux(258×54) */}
        <TorusAuxCharts />

        {/* 右栏：ladder(254×132) + quant(99) + mix(55) 用嵌套 flex 叠放 */}
        <div className="area-ladder" style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ flex: "132 132 0" }}>
            <ScoreLadder />
          </div>
          <div style={{ flex: "99 99 0" }}>
            <QuantMetrics />
          </div>
          <div style={{ flex: "55 55 0" }}>
            <ScoreMix />
          </div>
        </div>

        {/* 底部左：river(258×141) */}
        <MatchRiver />

        {/* 底部右：tape(72) + agent-log(69) */}
        <div className="area-tape" style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ flex: "72 72 0" }}>
            <TradeTape />
          </div>
          <div style={{ flex: "69 69 0" }}>
            <AgentLog />
          </div>
        </div>

        <StatusBar />
      </div>
    </div>
  );
});
