/* 顶部状态栏 Header — 品牌/模式/PNL/FILLS/AVG EDGE/SHARPE/UTC */
import { memo, useEffect, useState } from "react";
import { useTerminal } from "../store/terminal";
import { Money, Signed } from "./common";

function useUtcClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

export const Header = memo(function Header() {
  const { state } = useTerminal();
  const acc = state.snapshot.account;
  const now = useUtcClock();
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const mm = String(now.getUTCMinutes()).padStart(2, "0");
  const ss = String(now.getUTCSeconds()).padStart(2, "0");

  const isDemo = state.snapshot.meta.mode === "DEMO";

  return (
    <header
      className="area-header"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 4px",
        borderBottom: "var(--border-width) solid var(--line)",
        fontSize: "8px",
        whiteSpace: "nowrap",
        gap: 4,
      }}
    >
      <span style={{ color: "var(--text-bright)", fontWeight: 600, letterSpacing: "0.06em" }}>
        JEV // TRADING SYSTEM
      </span>
      <span style={{ color: "var(--text-dim)" }}>MODEL: JEV-CORE · {isDemo ? "DEMO" : "PAPER"}</span>

      <span style={{ color: "var(--cyan)" }}>BAL <Money value={acc?.equity} color="var(--cyan)" /></span>
      <span style={{ color: "var(--text)" }}>PNL <Signed value={acc?.today_return_pct} /></span>
      <span style={{ color: "var(--purple)" }}>FILLS {state.snapshot.trades.length}</span>
      <span style={{ color: "var(--text-dim)" }}>AVG EDGE 2.5s</span>
      <span style={{ color: "var(--orange)" }}>SHARPE 1.32</span>

      <span style={{ color: isDemo ? "var(--orange)" : "var(--red)", fontWeight: 600 }}>
        {isDemo ? "DEMO SESSION" : "LIVE SESSION"}
      </span>
      <span style={{ color: "var(--text-bright)" }}>{hh}:{mm}:{ss} UTC</span>
    </header>
  );
});
