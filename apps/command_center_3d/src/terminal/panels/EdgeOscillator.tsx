/* Edge Oscillator — 多条指标曲线 + 青色面积 + 右侧小数指标 */
import { memo, useMemo } from "react";
import { useTerminal } from "../store/terminal";
import { Panel } from "./common";

function genSeries(seed: number, n = 80) {
  const s: number[] = [];
  let v = 0;
  let a = seed >>> 0;
  for (let i = 0; i < n; i++) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const r = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    v += (r - 0.48) * 4;
    s.push(v);
  }
  return s;
}

export const EdgeOscillator = memo(function EdgeOscillator() {
  const { state } = useTerminal();
  const seq = state.snapshot.meta.sequence;

  const { white, cyan, orange, purple, area } = useMemo(() => {
    const w = genSeries(10 + seq);
    const c = genSeries(20 + seq);
    const o = genSeries(30 + seq);
    const p = genSeries(40 + seq);
    return { white: w, cyan: c, orange: o, purple: p, area: c };
  }, [seq]);

  const W = 254;
  const H = 66;
  const toPath = (data: number[]) => {
    const min = Math.min(...data);
    const max = Math.max(...data);
    const range = max - min || 1;
    return data
      .map((v, i) => {
        const x = (i / (data.length - 1)) * W;
        const y = H - ((v - min) / range) * (H - 4) - 2;
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  };

  const areaPath = useMemo(() => {
    const min = Math.min(...area);
    const max = Math.max(...area);
    const range = max - min || 1;
    const line = area
      .map((v, i) => {
        const x = (i / (area.length - 1)) * W;
        const y = H - ((v - min) / range) * (H - 4) - 2;
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
    return `${line} L${W},${H} L0,${H} Z`;
  }, [area]);

  const lastVal = (d: number[]) => d[d.length - 1]?.toFixed(2) ?? "—";

  return (
    <Panel title="EDGE OSCILLATOR" badge="TELEMETRY" badgeClass="badge-ok" style={{ flex: 1, minHeight: 0 }}>
      <svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: "block" }}>
        <path d={areaPath} fill="rgba(61,200,217,0.12)" />
        <path d={toPath(white)} fill="none" stroke="var(--text-bright)" strokeWidth={0.6} />
        <path d={toPath(orange)} fill="none" stroke="var(--orange)" strokeWidth={0.6} />
        <path d={toPath(purple)} fill="none" stroke="var(--purple)" strokeWidth={0.6} />
        <path d={toPath(cyan)} fill="none" stroke="var(--cyan)" strokeWidth={0.8} />
      </svg>
      <div style={{ position: "absolute", top: 14, right: 3, fontSize: "7px", color: "var(--text-dim)", textAlign: "right", lineHeight: 1.4 }}>
        <div>RSI {lastVal(purple)}</div>
        <div style={{ color: "var(--orange)" }}>MACD {lastVal(orange)}</div>
        <div style={{ color: "var(--cyan)" }}>EDGE {lastVal(cyan)}</div>
      </div>
    </Panel>
  );
});
