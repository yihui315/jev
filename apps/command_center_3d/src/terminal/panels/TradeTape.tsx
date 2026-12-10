/* Trade Tape — 红青成交气泡 + 最新成交表（按成交 ID 去重） */
import { memo } from "react";
import { useTerminal } from "../store/terminal";
import { Panel } from "./common";

export const TradeTape = memo(function TradeTape() {
  const { state } = useTerminal();
  const trades = state.snapshot.trades.slice(0, 10);
  const isPaper = state.snapshot.meta.mode === "PUBLIC_PAPER";

  // G9: 无成交时明确显示（PUBLIC_PAPER 下可能是真实空账本）
  if (trades.length === 0) {
    return (
      <Panel title="TRADE TAPE" badge={isPaper ? "NO FILLS" : "DEMO"} badgeClass={isPaper ? "badge-warn" : "badge-demo"}>
        <div style={{ padding: "4px 6px", fontSize: "7px", color: "var(--text-dim)", lineHeight: 1.6 }}>
          <div>NO FILLS</div>
          <div style={{ color: "var(--text-dim)" }}>
            {isPaper ? "source: /api/jev/paper/orders (server projection)" : "DEMO fixture"}
          </div>
        </div>
      </Panel>
    );
  }

  return (
    <Panel title="TRADE TAPE" badge="FILLS" badgeClass="badge-ok">
      <div style={{ padding: "1px 3px", overflow: "hidden" }}>
        {trades.map((t) => (
          <div
            key={t.id}
            style={{
              display: "grid",
              gridTemplateColumns: "24px 34px 1fr 1fr 1fr",
              gap: 2,
              fontSize: "7px",
              lineHeight: 1.4,
              borderBottom: "1px solid var(--line-soft)",
            }}
          >
            <span style={{ color: "var(--text-dim)" }}>{new Date(t.ts).toISOString().slice(11, 19)}</span>
            <span style={{ color: t.side === "BUY" ? "var(--cyan)" : "var(--red)" }}>{t.side}</span>
            <span style={{ color: "var(--text)" }}>{t.symbol.replace("/USDT", "")}</span>
            <span style={{ color: "var(--text-bright)" }}>{t.price}</span>
            <span style={{ color: "var(--text-dim)" }}>{t.qty}</span>
          </div>
        ))}
      </div>
    </Panel>
  );
});
