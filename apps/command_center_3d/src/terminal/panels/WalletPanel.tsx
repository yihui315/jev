/* Wallet + Payout Matrix — 左上区域（130×157），上下堆叠 */
import { memo } from "react";
import { useTerminal } from "../store/terminal";
import { Money, Row, Signed, Panel } from "./common";

const MATRIX = [
  [1, 0, 1, 0, 1],
  [0, 1, 1, 0, 0],
  [1, 1, 0, 1, 0],
  [0, 0, 1, 0, 1],
  [1, 0, 0, 1, 1],
];

export const WalletPanel = memo(function WalletPanel() {
  const { state } = useTerminal();
  const acc = state.snapshot.account;
  const isDemo = state.snapshot.meta.mode === "DEMO";

  return (
    <div className="area-wallet" style={{ display: "flex", flexDirection: "column" }}>
      <Panel title="WALLET" badge={isDemo ? "DEMO" : "PAPER"} badgeClass={isDemo ? "badge-demo" : "badge-paper"} style={{ flex: 1, minHeight: 0 }}>
        <div style={{ padding: "2px 3px" }}>
          <div style={{ fontSize: "8px", color: "var(--text-dim)" }}>ALL ASSETS</div>
          <div style={{ fontSize: "13px", color: "var(--cyan)", fontWeight: 700, lineHeight: 1.3 }}>
            <Money value={acc?.equity} />
          </div>
          <Row label="已实现盈亏" color={Number(acc?.realized_pnl ?? 0) >= 0 ? "var(--red)" : "var(--cyan)"}>
            <Money value={acc?.realized_pnl} />
          </Row>
          <Row label="未实现盈亏" color={Number(acc?.unrealized_pnl ?? 0) >= 0 ? "var(--red)" : "var(--cyan)"}>
            <Money value={acc?.unrealized_pnl} />
          </Row>
          <Row label="今日收益率"><Signed value={acc?.today_return_pct} /></Row>
          <Row label="仓位使用率" color="var(--purple)">{acc?.position_usage_pct ?? "—"}%</Row>
        </div>
      </Panel>

      <Panel title="PAYOUT MATRIX" badge="CORR" badgeClass="badge-paper" style={{ flex: 1, minHeight: 0 }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(5, 1fr)",
            gap: 1,
            padding: 2,
          }}
        >
          {MATRIX.flat().map((v, i) => (
            <div
              key={i}
              title={`资产对 #${i}: ${v ? "正相关" : "负相关"}`}
              style={{
                aspectRatio: "1",
                background: v ? "rgba(180,71,78,0.65)" : "rgba(61,200,217,0.45)",
                border: "1px solid var(--line-soft)",
              }}
            />
          ))}
        </div>
        <div style={{ fontSize: "7px", color: "var(--text-dim)", padding: "0 3px" }}>
          红=正相关 · 青=负相关 · 样本 N=500
        </div>
      </Panel>
    </div>
  );
});
