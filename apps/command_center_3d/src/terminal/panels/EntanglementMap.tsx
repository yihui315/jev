/* Entanglement Map — 圆形关联网络（Canvas2D）
 * G14: 边权优先映射真实资产相关性（Pearson 相关系数，来自 klines 历史收益序列）；
 *      无真实数据时回退为确定性 DEMO 动画（明确标注 VISUALIZATION）。
 */
import { memo, useEffect, useRef } from "react";
import { useTerminal } from "../store/terminal";
import { Panel } from "./common";

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NODES = 24;

export const EntanglementMap = memo(function EntanglementMap() {
  const { state } = useTerminal();
  const ref = useRef<HTMLCanvasElement>(null);
  const seq = state.snapshot.meta.sequence;
  const corr = state.snapshot.correlation ?? null;
  const useReal = corr !== null && corr.is_real && corr.symbols.length >= 2;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const cx = w / 2;
    const cy = h / 2;

    ctx.clearRect(0, 0, w, h);

    if (useReal && corr) {
      // —— 真实相关性映射（G14）——
      const syms = corr.symbols;
      const n = syms.length;
      const R = Math.min(w, h) * 0.34;
      const nodes = syms.map((_, i) => {
        const angle = (i / n) * Math.PI * 2 - Math.PI / 2;
        return {
          x: cx + Math.cos(angle) * R,
          y: cy + Math.sin(angle) * R,
          label: syms[i].replace("USDT", ""),
        };
      });
      // 边：相关系数 → 颜色（正=青，负=红）+ 线宽（|corr| → 粗细）
      ctx.lineWidth = 1;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const v = corr.matrix[i]?.[j] ?? 0;
          const alpha = 0.12 + Math.abs(v) * 0.5;
          ctx.strokeStyle = v >= 0 ? `rgba(61,200,217,${alpha})` : `rgba(180,71,78,${alpha})`;
          ctx.lineWidth = 0.4 + Math.abs(v) * 1.4;
          ctx.beginPath();
          ctx.moveTo(nodes[i].x, nodes[i].y);
          ctx.lineTo(nodes[j].x, nodes[j].y);
          ctx.stroke();
        }
      }
      // 节点（大小映射 |平均相关性|，即资产的市场影响力）
      for (let i = 0; i < n; i++) {
        const avgAbs = corr.matrix[i] ? corr.matrix[i].reduce((s, v, k) => (k === i ? s : s + Math.abs(v)), 0) / (n - 1) : 0;
        const radius = 2.2 + avgAbs * 4;
        ctx.fillStyle = "rgba(200,192,228,0.9)";
        ctx.beginPath();
        ctx.arc(nodes[i].x, nodes[i].y, radius, 0, Math.PI * 2);
        ctx.fill();
        // 标签
        ctx.fillStyle = "rgba(160,160,190,0.9)";
        ctx.font = "6px 'JetBrains Mono', monospace";
        ctx.textAlign = "center";
        ctx.fillText(nodes[i].label, nodes[i].x, nodes[i].y - radius - 2);
      }
      // 标注数据来源
      ctx.fillStyle = "rgba(140,140,170,0.8)";
      ctx.font = "5.5px 'JetBrains Mono', monospace";
      ctx.textAlign = "left";
      ctx.fillText("CORR · REAL KLINE", 2, h - 2);
    } else {
      // —— DEMO 回退（无真实相关性时，明确标注 VISUALIZATION）——
      const rng = mulberry32(42);
      const R = Math.min(w, h) * 0.38;
      const nodes = Array.from({ length: NODES }, (_, i) => {
        const angle = (i / NODES) * Math.PI * 2 + (rng() - 0.5) * 0.3;
        const rad = R * (0.75 + rng() * 0.25);
        return { x: cx + Math.cos(angle) * rad, y: cy + Math.sin(angle) * rad, a: angle };
      });
      ctx.lineWidth = 0.5;
      for (let i = 0; i < NODES; i++) {
        for (let j = i + 1; j < NODES; j++) {
          const dist = Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y);
          if (dist > R * 1.4) continue;
          const corrVal = Math.sin(i * 1.7 + j * 0.9 + seq * 0.05);
          const alpha = 0.1 + Math.abs(corrVal) * 0.25;
          ctx.strokeStyle = corrVal >= 0 ? `rgba(61,200,217,${alpha})` : `rgba(180,71,78,${alpha})`;
          ctx.beginPath();
          ctx.moveTo(nodes[i].x, nodes[i].y);
          ctx.lineTo(nodes[j].x, nodes[j].y);
          ctx.stroke();
        }
      }
      for (const nd of nodes) {
        ctx.fillStyle = "rgba(200,192,228,0.85)";
        ctx.beginPath();
        ctx.arc(nd.x, nd.y, 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "rgba(211,163,74,0.9)";
      ctx.beginPath();
      ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(140,140,170,0.8)";
      ctx.font = "5.5px 'JetBrains Mono', monospace";
      ctx.textAlign = "left";
      ctx.fillText("VISUALIZATION · DEMO", 2, h - 2);
    }
  }, [seq, useReal, corr]);

  return (
    <Panel title="ENTANGLEMENT MAP" badge={useReal ? "REAL CORR" : "DEMO"} badgeClass={useReal ? "badge-ok" : "badge-paper"}>
      <canvas ref={ref} style={{ width: "100%", height: "100%", display: "block" }} />
    </Panel>
  );
});
