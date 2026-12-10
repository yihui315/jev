/* StatusBar (Footer) — PAPER/策略数量/风险锁/风控状态 */
import { memo } from "react";
import { useTerminal } from "../store/terminal";

export const StatusBar = memo(function StatusBar() {
  const { state } = useTerminal();
  const risk = state.snapshot.risk;
  const isDemo = state.snapshot.meta.mode === "DEMO";

  return (
    <footer
      className="area-footer"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 4px",
        borderTop: "var(--border-width) solid var(--line)",
        fontSize: "8px",
        whiteSpace: "nowrap",
        gap: 4,
      }}
    >
      <span style={{ color: isDemo ? "var(--orange)" : "var(--cyan)", fontWeight: 700 }}>
        {isDemo ? "DEMO" : "PAPER"} — {risk.live_trading_enabled ? "LIVE" : "PAPER-ONLY"}
      </span>
      <span style={{ color: "var(--text-dim)" }}>策略 5 · 信号 {state.snapshot.scores.length}</span>
      <span style={{ color: risk.kill_switch ? "var(--red)" : "var(--cyan)" }}>
        {risk.kill_switch ? "RISK LOCKED" : "RISK OK"}
      </span>
      <span style={{ color: risk.daily_loss_locked || risk.drawdown_locked ? "var(--red)" : "var(--text-dim)" }}>
        {risk.daily_loss_locked ? "日亏损熔断" : risk.drawdown_locked ? "回撤熔断" : "风控正常"}
      </span>
      <span style={{ color: "var(--text-dim)" }}>LIVE_TRADING=false</span>
    </footer>
  );
});
