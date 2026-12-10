/* Match River — 顶部四类微图 + 下部多色堆叠柱（事件时间轴） */
import { memo, useMemo } from "react";
import { useTerminal } from "../store/terminal";
import { Panel } from "./common";

export const MatchRiver = memo(function MatchRiver() {
  const { state } = useTerminal();
  const seq = state.snapshot.meta.sequence;

  const cols = useMemo(() => {
    let a = 3000 + seq;
    const out: { h: number; color: string }[][] = [];
    const palette = ["rgba(180,71,78,0.8)", "rgba(61,200,217,0.7)", "rgba(211,163,74,0.7)", "rgba(166,156,203,0.6)"];
    for (let t = 0; t < 36; t++) {
      const stack: { h: number; color: string }[] = [];
      let total = 0;
      for (let k = 0; k < 4; k++) {
        a = (a * 1103515245 + 12345) & 0x7fffffff;
        const h = (a / 0x7fffffff) * 20;
        stack.push({ h, color: palette[k] });
        total += h;
      }
      // 归一化堆叠高度
      out.push(stack.map((s) => ({ h: s.h, color: s.color })));
    }
    return out;
  }, [seq]);

  return (
    <Panel title="MATCH RIVER // MANIFOLD" badge="EVENTS" badgeClass="badge-ok" className="area-river">
      <div style={{ display: "flex", height: "100%", flexDirection: "column" }}>
        {/* 顶部微图：横条 + 散点 + 直方图 */}
        <div style={{ display: "flex", height: 30, gap: 2, padding: 2, borderBottom: "1px solid var(--line-soft)" }}>
          <div style={{ flex: 1, background: "var(--bg-panel)" }}>
            {Array.from({ length: 16 }).map((_, i) => (
              <div key={i} style={{ display: "inline-block", width: "5%", height: `${8 + (i % 5) * 3}px`, background: "rgba(211,163,74,0.6)", marginRight: 1 }} />
            ))}
          </div>
          <div style={{ flex: 1, background: "var(--bg-panel)" }} />
          <div style={{ flex: 1, display: "flex", alignItems: "flex-end", gap: 1 }}>
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} style={{ flex: 1, height: `${6 + (i * 13) % 22}px`, background: "rgba(180,71,78,0.6)" }} />
            ))}
          </div>
        </div>
        {/* 下部多色堆叠柱 */}
        <div style={{ flex: 1, display: "flex", alignItems: "flex-end", gap: 1, padding: "2px 3px" }}>
          {cols.map((stack, t) => (
            <div key={t} style={{ flex: 1, display: "flex", flexDirection: "column-reverse", height: "100%" }}>
              {stack.map((s, k) => (
                <div key={k} style={{ height: `${s.h}px`, background: s.color, width: "100%" }} />
              ))}
            </div>
          ))}
        </div>
        <div style={{ fontSize: "6px", color: "var(--text-dim)", padding: "0 3px" }}>
          事件类别: 成交/信号/风控/市场 · 时间窗口 60s
        </div>
      </div>
    </Panel>
  );
});
