/* Quant Metrics — 多条收益曲线 + 紫色填充 + 右侧图例 */
import { memo, useMemo } from "react";
import { useTerminal } from "../store/terminal";
import { Panel } from "./common";

export const QuantMetrics = memo(function QuantMetrics() {
  const { state } = useTerminal();
  const seq = state.snapshot.meta.sequence;

  const { equity, benchmark, strategy } = useMemo(() => {
    const gen = (seed: number, drift: number, n = 90) => {
      const out: number[] = [];
      let v = 0;
      let a = seed >>> 0;
      for (let i = 0; i < n; i++) {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        const r = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        v += drift + (r - 0.5) * 2.2;
        out.push(v);
      }
      return out;
    };
    return {
      equity: gen(100 + seq, 0.12),
      benchmark: gen(200 + seq, 0.05),
      strategy: gen(300 + seq, 0.18),
    };
  }, [seq]);

  const W = 254;
  const H = 80;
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
    const min = Math.min(...equity);
    const max = Math.max(...equity);
    const range = max - min || 1;
    const line = equity
      .map((v, i) => {
        const x = (i / (equity.length - 1)) * W;
        const y = H - ((v - min) / range) * (H - 4) - 2;
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
    return `${line} L${W},${H} L0,${H} Z`;
  }, [equity]);

  return (
    <Panel title="QUANT METRICS" badge="PERF" badgeClass="badge-ok" className="area-ladder">
      <div style={{ position: "relative", height: "100%" }}>
        <svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: "block" }}>
          <path d={areaPath} fill="rgba(166,156,203,0.18)" />
          <path d={toPath(benchmark)} fill="none" stroke="var(--text-dim)" strokeWidth={0.5} strokeDasharray="2 2" />
          <path d={toPath(strategy)} fill="none" stroke="var(--orange)" strokeWidth={0.6} />
          <path d={toPath(equity)} fill="none" stroke="var(--cyan)" strokeWidth={0.8} />
        </svg>
        <div style={{ position: "absolute", top: 14, right: 3, fontSize: "7px", lineHeight: 1.4, textAlign: "right" }}>
          <div style={{ color: "var(--cyan)" }}>■ 权益</div>
          <div style={{ color: "var(--orange)" }}>■ 策略</div>
          <div style={{ color: "var(--text-dim)" }}>■ 基准</div>
          <div style={{ color: "var(--text)" }}>Sharpe 1.32</div>
          <div style={{ color: "var(--red)" }}>MDD -8.2%</div>
        </div>
      </div>
    </Panel>
  );
});
