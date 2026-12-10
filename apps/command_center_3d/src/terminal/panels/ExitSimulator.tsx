/* Exit Simulator — 蒙特卡洛退出模拟，固定种子，仅参数变化时重算 */
import { memo, useMemo } from "react";
import { useTerminal } from "../store/terminal";
import { Panel } from "./common";

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const ExitSimulator = memo(function ExitSimulator() {
  const { state } = useTerminal();
  const seq = state.snapshot.meta.sequence;

  // 固定种子（seed 不随 seq 变，只有参数变化才重算）——演示固定种子
  const paths = useMemo(() => {
    const rng = mulberry32(777);
    const N = 28;
    const T = 40;
    return Array.from({ length: N }, () => {
      const p: number[] = [0];
      let v = 0;
      for (let t = 0; t < T; t++) {
        v += (rng() - 0.5) * 3;
        p.push(v);
      }
      return p;
    });
  }, []);

  const W = 180;
  const H = 60;
  const UP = 26; // 上界（止盈）
  const DN = -22; // 下界（止损）

  const toPts = (data: number[]) => {
    const min = -30;
    const max = 30;
    return data
      .map((v, i) => {
        const x = (i / (data.length - 1)) * W;
        const y = H / 2 - (v / (max - min)) * (H - 6);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  };

  const yOf = (v: number) => (H / 2 - (v / 60) * (H - 6)).toFixed(1);

  // 统计（固定）
  const winProb = 62;
  const lossProb = 31;
  const expRet = 12.4;

  return (
    <Panel title="EXIT SIMULATOR" badge="MONTE-CARLO" badgeClass="badge-warn" style={{ flex: 1, minHeight: 0, position: "relative" }}>
      <div style={{ position: "absolute", inset: "14px 4px 4px", display: "flex", alignItems: "center" }}>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ flex: "none" }}>
          {/* 上下界 */}
          <line x1="0" y1={yOf(UP)} x2={W} y2={yOf(UP)} stroke="var(--red)" strokeWidth={0.5} strokeDasharray="2 2" />
          <line x1="0" y1={yOf(DN)} x2={W} y2={yOf(DN)} stroke="var(--cyan)" strokeWidth={0.5} strokeDasharray="2 2" />
          {/* 路径 */}
          {paths.map((p, i) => (
            <polyline
              key={i}
              points={toPts(p)}
              fill="none"
              stroke={i % 3 === 0 ? "rgba(61,200,217,0.5)" : "rgba(180,71,78,0.35)"}
              strokeWidth={0.5}
            />
          ))}
        </svg>
        <div style={{ fontSize: "7px", color: "var(--text-dim)", marginLeft: 6, lineHeight: 1.5, flex: "none" }}>
          <div style={{ color: "var(--cyan)" }}>TP +{UP}%</div>
          <div style={{ color: "var(--red)" }}>SL {DN}%</div>
          <div>WIN <span style={{ color: "var(--cyan)" }}>{winProb}%</span></div>
          <div>LOSS <span style={{ color: "var(--red)" }}>{lossProb}%</span></div>
          <div>EV <span style={{ color: "var(--orange)" }}>+{expRet}%</span></div>
        </div>
      </div>
    </Panel>
  );
});
