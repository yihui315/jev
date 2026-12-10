/* TerminalShell — 组织 15 个区域 + 等比缩放适配视口
 *
 * G7 修复：统一用包裹 div（带 area-* 类）做绝对定位，内部 Panel 组件
 * 不带 area 类，避免 position:relative 覆盖绝对定位导致的错位。
 */
import { memo, useEffect, useState } from "react";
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

const col = { display: "flex", flexDirection: "column" } as const;

export const TerminalShell = memo(function TerminalShell() {
  const scale = useFitScale();

  return (
    <div className="terminal-shell">
      <div className="terminal-canvas" style={{ transform: `scale(${scale})` }}>
        <Header />
        <MarketTicker />

        {/* 左上：wallet(0,36,130,157) */}
        <div className="area-wallet" style={col}>
          <WalletPanel />
        </div>

        {/* 左中上：entanglement(130,36,128,157) */}
        <div className="area-entangle" style={col}>
          <EntanglementMap />
        </div>

        {/* 右上：edge(78) + exit(79)，共 157 高 */}
        <div className="area-edge" style={col}>
          <div style={{ flex: "78 78 0", minHeight: 0, overflow: "hidden" }}>
            <EdgeOscillator />
          </div>
          <div style={{ flex: "79 79 0", minHeight: 0, overflow: "hidden" }}>
            <ExitSimulator />
          </div>
        </div>

        {/* 左中：torus(0,193,258,232) */}
        <div className="area-torus" style={col}>
          <FairPTorus />
        </div>

        {/* 左下：aux(0,425,258,54) */}
        <div className="area-aux" style={col}>
          <TorusAuxCharts />
        </div>

        {/* 右中：ladder(132) + quant(99) + mix(55)，共 286 高 */}
        <div className="area-ladder" style={col}>
          <div style={{ flex: "132 132 0", minHeight: 0, overflow: "hidden" }}>
            <ScoreLadder />
          </div>
          <div style={{ flex: "99 99 0", minHeight: 0, overflow: "hidden" }}>
            <QuantMetrics />
          </div>
          <div style={{ flex: "55 55 0", minHeight: 0, overflow: "hidden" }}>
            <ScoreMix />
          </div>
        </div>

        {/* 底部左：river(0,479,258,141) */}
        <div className="area-river" style={col}>
          <MatchRiver />
        </div>

        {/* 底部右：tape(72) + agent-log(69)，共 141 高 */}
        <div className="area-tape" style={col}>
          <div style={{ flex: "72 72 0", minHeight: 0, overflow: "hidden" }}>
            <TradeTape />
          </div>
          <div style={{ flex: "69 69 0", minHeight: 0, overflow: "hidden" }}>
            <AgentLog />
          </div>
        </div>

        <StatusBar />
      </div>
    </div>
  );
});
