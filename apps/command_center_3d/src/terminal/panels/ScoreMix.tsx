/* Score Mix — 青橙直方图 + 散点 */
import { memo, useMemo } from "react";
import { useTerminal } from "../store/terminal";
import { Panel } from "./common";

export const ScoreMix = memo(function ScoreMix() {
  const { state } = useTerminal();
  const seq = state.snapshot.meta.sequence;

  const { bars, scatter } = useMemo(() => {
    let a = 500 + seq;
    const b: number[] = [];
    for (let i = 0; i < 14; i++) {
      a = (a * 1103515245 + 12345) & 0x7fffffff;
      b.push((a / 0x7fffffff) * 28);
    }
    const sc: [number, number][] = [];
    for (let i = 0; i < 30; i++) {
      a = (a * 1103515245 + 12345) & 0x7fffffff;
      const x = (a / 0x7fffffff) * 100;
      a = (a * 1103515245 + 12345) & 0x7fffffff;
      const y = (a / 0x7fffffff) * 100;
      sc.push([x, y]);
    }
    return { bars: b, scatter: sc };
  }, [seq]);

  return (
    <Panel title="SCORE MIX" badge="DIST" badgeClass="badge-warn" className="area-ladder">
      <div style={{ display: "flex", height: "100%" }}>
        <div style={{ flex: 1, display: "flex", alignItems: "flex-end", gap: 1, padding: "2px 3px" }}>
          {bars.map((v, i) => (
            <div
              key={i}
              style={{
                flex: 1,
                height: `${v}px`,
                background: i % 2 === 0 ? "rgba(61,200,217,0.7)" : "rgba(211,163,74,0.7)",
              }}
            />
          ))}
        </div>
        <svg width="50%" height="100%" viewBox="0 0 100 50" preserveAspectRatio="none" style={{ flex: 1 }}>
          {scatter.map(([x, y], i) => (
            <circle key={i} cx={x} cy={50 - y * 0.5} r={1} fill="rgba(61,200,217,0.7)" />
          ))}
        </svg>
      </div>
    </Panel>
  );
});
