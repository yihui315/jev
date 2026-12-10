/* Live ticker — 红色 LIVE FEED + 连续横移价格 */
import { memo, useEffect, useRef, useState } from "react";
import { useTerminal } from "../store/terminal";

export const MarketTicker = memo(function MarketTicker() {
  const { state } = useTerminal();
  const ticker = state.snapshot.ticker;
  const [flash, setFlash] = useState<Record<string, "up" | "down">>({});
  const prev = useRef<Record<string, number>>({});

  // 仅对变化的数字局部闪烁（200-400ms）
  useEffect(() => {
    const next: Record<string, "up" | "down"> = {};
    for (const t of ticker) {
      const p = prev.current[t.symbol];
      const c = Number(t.price);
      if (p !== undefined && p !== c) {
        next[t.symbol] = c > p ? "up" : "down";
      }
      prev.current[t.symbol] = c;
    }
    if (Object.keys(next).length) {
      setFlash(next);
      const id = window.setTimeout(() => setFlash({}), 320);
      return () => window.clearTimeout(id);
    }
  }, [ticker]);

  return (
    <div
      className="area-ticker"
      style={{
        display: "flex",
        alignItems: "center",
        overflow: "hidden",
        borderBottom: "var(--border-width) solid var(--line)",
        fontSize: "8px",
        whiteSpace: "nowrap",
      }}
    >
      <span
        style={{
          color: "var(--red)",
          fontWeight: 700,
          padding: "0 4px",
          letterSpacing: "0.08em",
          flex: "none",
        }}
      >
        LIVE FEED
      </span>
      <div
        style={{
          display: "flex",
          gap: 12,
          animation: "ticker-scroll 18s linear infinite",
          paddingLeft: 8,
        }}
      >
        {[...ticker, ...ticker].map((t, i) => (
          <span
            key={`${t.symbol}-${i}`}
            className={flash[t.symbol] === "up" ? "flash-up" : flash[t.symbol] === "down" ? "flash-down" : ""}
            style={{ color: t.up ? "var(--cyan)" : "var(--red)", flex: "none" }}
          >
            {t.symbol} {t.price} {t.up ? "+" : ""}{t.change_pct}%
          </span>
        ))}
      </div>
      <style>{`@keyframes ticker-scroll { 0% { transform: translateX(0); } 100% { transform: translateX(-50%); } }`}</style>
    </div>
  );
});
