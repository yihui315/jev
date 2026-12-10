/* Entanglement Map — 圆形关联网络（Canvas2D），边权来自滚动相关性（DEMO） */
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

    const rng = mulberry32(42);
    const cx = w / 2;
    const cy = h / 2;
    const R = Math.min(w, h) * 0.38;

    // 稳定坐标
    const nodes = Array.from({ length: NODES }, (_, i) => {
      const angle = (i / NODES) * Math.PI * 2 + (rng() - 0.5) * 0.3;
      const rad = R * (0.75 + rng() * 0.25);
      return { x: cx + Math.cos(angle) * rad, y: cy + Math.sin(angle) * rad, a: angle };
    });

    ctx.clearRect(0, 0, w, h);

    // 连线（边权随 seq 缓变）
    ctx.lineWidth = 0.5;
    for (let i = 0; i < NODES; i++) {
      for (let j = i + 1; j < NODES; j++) {
        const dist = Math.hypot(nodes[i].x - nodes[j].x, nodes[i].y - nodes[j].y);
        if (dist > R * 1.4) continue;
        const corr = Math.sin(i * 1.7 + j * 0.9 + seq * 0.05);
        const alpha = 0.1 + Math.abs(corr) * 0.25;
        ctx.strokeStyle = corr >= 0 ? `rgba(61,200,217,${alpha})` : `rgba(180,71,78,${alpha})`;
        ctx.beginPath();
        ctx.moveTo(nodes[i].x, nodes[i].y);
        ctx.lineTo(nodes[j].x, nodes[j].y);
        ctx.stroke();
      }
    }

    // 节点
    for (const n of nodes) {
      ctx.fillStyle = "rgba(200,192,228,0.85)";
      ctx.beginPath();
      ctx.arc(n.x, n.y, 1.4, 0, Math.PI * 2);
      ctx.fill();
    }
    // 中心高亮
    ctx.fillStyle = "rgba(211,163,74,0.9)";
    ctx.beginPath();
    ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }, [seq]);

  return (
    <Panel title="ENTANGLEMENT MAP" badge="SITE #12" badgeClass="badge-paper" className="area-entangle">
      <canvas ref={ref} style={{ width: "100%", height: "100%", display: "block" }} />
    </Panel>
  );
});
