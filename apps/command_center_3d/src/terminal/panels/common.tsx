/* 共享小组件：面板容器、数字显示、迷你 sparkline */
import { memo, type ReactNode } from "react";

export interface PanelProps {
  title: string;
  badge?: string;
  badgeClass?: string;
  className?: string;
  children: ReactNode;
  style?: React.CSSProperties;
}

export const Panel = memo(function Panel({
  title,
  badge,
  badgeClass = "badge-demo",
  className = "",
  children,
  style,
}: PanelProps) {
  return (
    <section className={`panel ${className}`} style={style}>
      <div className="panel-title">
        <span>{title}</span>
        {badge && <span className={`badge ${badgeClass}`}>{badge}</span>}
      </div>
      <div className="panel-body">{children}</div>
    </section>
  );
});

/* 精确金额显示：十进制字符串 + tabular-nums，不做二进制浮点四舍五入 */
export function Money({ value, color, prefix = "$" }: { value: string | number | null | undefined; color?: string; prefix?: string }) {
  if (value === null || value === undefined || value === "") {
    return <span style={{ color: "var(--text-dim)" }}>—</span>;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return <span style={{ color: "var(--text-dim)" }}>—</span>;
  const text = `${prefix}${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return <span style={color ? { color } : undefined}>{text}</span>;
}

/* 带正负号的颜色（西方终端习惯：正=青/绿，负=红，与参考帧一致） */
export function Signed({ value, suffix = "%" }: { value: string | number | null | undefined; suffix?: string }) {
  if (value === null || value === undefined || value === "") {
    return <span style={{ color: "var(--text-dim)" }}>—</span>;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return <span style={{ color: "var(--text-dim)" }}>—</span>;
  const color = n >= 0 ? "var(--cyan)" : "var(--red)";
  const sign = n > 0 ? "+" : "";
  return <span style={{ color }}>{sign}{n.toFixed(2)}{suffix}</span>;
}

/* 迷你 sparkline（纯 SVG，轻量） */
export function Sparkline({ data, width = 40, height = 14, color = "var(--cyan)" }: { data: number[]; width?: number; height?: number; color?: string }) {
  if (!data || data.length < 2) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const pts = data
    .map((v, i) => {
      const x = (i / (data.length - 1)) * width;
      const y = height - ((v - min) / range) * (height - 2) - 1;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg width={width} height={height} style={{ display: "block" }}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth={0.8} />
    </svg>
  );
}

/* 数值行 */
export function Row({ label, children, color }: { label: string; children: ReactNode; color?: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "8px", lineHeight: "1.5" }}>
      <span style={{ color: "var(--text-dim)" }}>{label}</span>
      <span style={color ? { color } : undefined}>{children}</span>
    </div>
  );
}
