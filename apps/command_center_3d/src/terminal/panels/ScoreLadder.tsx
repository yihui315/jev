/* Score Ladder — 8 行评分榜：分数/置信风险条/迷你曲线/收益 */
import { memo } from "react";
import { useTerminal } from "../store/terminal";
import { Panel, Sparkline } from "./common";

export const ScoreLadder = memo(function ScoreLadder() {
  const { state } = useTerminal();
  const scores = state.snapshot.scores.slice(0, 8);
  const isPaper = state.snapshot.meta.mode === "PUBLIC_PAPER";

  // G9: PUBLIC_PAPER 下无真实评分源（strategies=NO_DATA），明确显示 UNAVAILABLE
  if (scores.length === 0) {
    return (
      <Panel title="SCORE LADDER" badge={isPaper ? "UNAVAILABLE" : "DEMO"} badgeClass={isPaper ? "badge-err" : "badge-demo"}>
        <div style={{ padding: "4px 6px", fontSize: "7px", color: "var(--text-dim)", lineHeight: 1.6 }}>
          <div>STRATEGY SCORES UNAVAILABLE</div>
          <div style={{ color: "var(--text-dim)" }}>source: /api/jev/strategies/status → NO_DATA</div>
          <div style={{ color: "var(--text-dim)" }}>no synthetic score produced</div>
        </div>
      </Panel>
    );
  }

  return (
    <Panel title="SCORE LADDER" badge="RANK" badgeClass="badge-ok">
      <div style={{ padding: "1px 3px" }}>
        {scores.map((s, i) => {
          const sc = s.score ?? 0;
          const color = sc >= 70 ? "var(--red)" : sc >= 50 ? "var(--orange)" : "var(--cyan)";
          return (
            <div
              key={s.symbol}
              style={{
                display: "grid",
                gridTemplateColumns: "14px 34px 1fr 40px 22px",
                gap: 3,
                alignItems: "center",
                fontSize: "8px",
                lineHeight: 1.35,
                borderBottom: "1px solid var(--line-soft)",
              }}
            >
              <span style={{ color: "var(--text-dim)" }}>{String(i + 1).padStart(2, "0")}</span>
              <span style={{ color: "var(--text)" }}>{s.symbol.replace("/USDT", "")}</span>
              <div style={{ display: "flex", gap: 2 }}>
                <div style={{ flex: 1, height: 3, background: "var(--line-soft)" }}>
                  <div style={{ width: `${sc}%`, height: "100%", background: color }} />
                </div>
                <div style={{ width: 20, height: 3, background: "var(--line-soft)" }}>
                  <div style={{ width: `${s.confidence ?? 0}%`, height: "100%", background: "var(--purple)" }} />
                </div>
              </div>
              <span style={{ color: s.signal === "BUY" ? "var(--red)" : s.signal === "SELL" ? "var(--cyan)" : "var(--text-dim)" }}>
                {s.signal === "BUY" ? "BUY" : s.signal === "SELL" ? "SELL" : "—"}
              </span>
              <Sparkline data={s.sparkline} width={22} height={10} color={color} />
            </div>
          );
        })}
      </div>
    </Panel>
  );
});
