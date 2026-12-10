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

  return (
    <Panel title="AGENT LOG" badge={state.snapshot.meta.mode === "DEMO" ? "DEMO" : "LIVE"} badgeClass={state.snapshot.meta.mode === "DEMO" ? "badge-demo" : "badge-live"} className="area-tape">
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
