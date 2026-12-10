/* Torus auxiliary — 微型曲线 + 紫色分布直方图 */
import { memo, useMemo } from "react";
import { useTerminal } from "../store/terminal";
import { Panel } from "./common";

export const TorusAuxCharts = memo(function TorusAuxCharts() {
  const { state } = useTerminal();
  const seq = state.snapshot.meta.sequence;

  const curve = useMemo(() => {
    const pts: string[] = [];
    for (let i = 0; i < 40; i++) {
      const x = (i / 39) * 120;
      const y = 20 + Math.sin(i * 0.5 + seq * 0.1) * 8 + Math.sin(i * 0.13) * 4;
      pts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return pts.join(" ");
  }, [seq]);

  const hist = useMemo(() => {
    const bars: number[] = [];
    let a = 900 + seq;
    for (let i = 0; i < 20; i++) {
      a = (a * 1103515245 + 12345) & 0x7fffffff;
      bars.push((a / 0x7fffffff) * 30);
    }
    return bars;
  }, [seq]);

  return (
    <Panel title="TORUS AUX" badge="DIST" badgeClass="badge-paper" className="area-aux">
      <div style={{ display: "flex", height: "100%" }}>
        <svg width="50%" height="100%" viewBox="0 0 120 40" preserveAspectRatio="none" style={{ flex: 1 }}>
          <path d={curve} fill="none" stroke="var(--cyan)" strokeWidth={0.7} />
        </svg>
        <div style={{ flex: 1, display: "flex", alignItems: "flex-end", gap: 1, padding: "0 3px" }}>
          {hist.map((v, i) => (
            <div
              key={i}
              style={{
                flex: 1,
                height: `${v}px`,
                background: `rgba(166,156,203,${0.3 + (v / 30) * 0.6})`,
              }}
            />
          ))}
        </div>
      </div>
    </Panel>
  );
});
