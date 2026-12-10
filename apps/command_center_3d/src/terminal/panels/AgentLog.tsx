/* Agent Log — 时间/彩色 Agent 标签/事件描述，增量追加 */
import { memo } from "react";
import { useTerminal } from "../store/terminal";
import { Panel } from "./common";

const AGENT_COLOR: Record<string, string> = {
  ANALYST: "var(--cyan)",
  STRATEGIST: "var(--orange)",
  RISK: "var(--red)",
  EXECUTOR: "var(--purple)",
  COORDINATOR: "var(--text-bright)",
  CLOSER: "var(--cyan)",
};

export const AgentLog = memo(function AgentLog() {
  const { state } = useTerminal();
  const log = state.snapshot.agent_log.slice(0, 8);
  const isPaper = state.snapshot.meta.mode === "PUBLIC_PAPER";
  const badge = isPaper ? "UNAVAILABLE" : "DEMO";
  const badgeClass = isPaper ? "badge-err" : "badge-demo";

  // G9/G16: PUBLIC_PAPER 下无真实 Agent 执行源（agents=BLOCKED），
  // 明确显示 UNAVAILABLE + 七类角色状态（MiniMax 唯一 callable 但 IDLE）
  if (log.length === 0) {
    return (
      <Panel title="AGENT LOG" badge={badge} badgeClass={badgeClass}>
        <div style={{ padding: "3px 6px", fontSize: "7px", color: "var(--text-dim)", lineHeight: 1.5 }}>
          <div>AGENT EXECUTION LOG UNAVAILABLE</div>
          <div style={{ marginTop: 2 }}>7 roles · status:</div>
          {["Coordinator", "Market Analyst", "Strategy Researcher", "Portfolio Analyst", "Risk Reviewer", "Execution Monitor", "Post Trade Analyst"].map((r) => (
            <div key={r} style={{ display: "flex", justifyContent: "space-between" }}>
              <span>{r}</span>
              <span style={{ color: "var(--text-dim)" }}>IDLE</span>
            </div>
          ))}
          <div style={{ marginTop: 2, color: "var(--text-dim)" }}>
            provider: MiniMax M3 (callable) · others UNAVAILABLE
          </div>
          <div style={{ color: "var(--text-dim)" }}>no fabricated agent calls</div>
        </div>
      </Panel>
    );
  }

  return (
    <Panel title="AGENT LOG" badge={badge} badgeClass={badgeClass}>
      <div style={{ padding: "1px 3px" }}>
        {log.map((l) => (
          <div
            key={l.seq}
            style={{
              display: "grid",
              gridTemplateColumns: "22px 30px 1fr",
              gap: 2,
              fontSize: "7px",
              lineHeight: 1.4,
              borderBottom: "1px solid var(--line-soft)",
            }}
          >
            <span style={{ color: "var(--text-dim)" }}>{new Date(l.ts).toISOString().slice(11, 19)}</span>
            <span style={{ color: AGENT_COLOR[l.agent] ?? "var(--text)" }}>{l.agent}</span>
            <span style={{ color: l.status === "RISK-REJECT" ? "var(--red)" : "var(--text)" }}>
              {l.action} · {l.detail}
            </span>
          </div>
        ))}
      </div>
    </Panel>
  );
});
