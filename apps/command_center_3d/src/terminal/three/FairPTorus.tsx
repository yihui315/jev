/* Microfish Fair-P Torus — Three.js 三维纤维环面网络（最高视觉优先级）
 *
 * 参数化环面：x=(R+r·cos v)·cos u, y=(R+r·cos v)·sin u, z=r·sin v
 * 白紫纤维网络：Points + LineSegments 批量绘制，seeded RNG 保持拓扑稳定。
 * 单渲染器 + 独立 rAF；节点/边权由资产相关性/评分/流动性映射（DEMO 标注）。
 * 性能：DPR 上限 2，离屏暂停，WebGL 丢失恢复，卸载 dispose。
 */
import { memo, useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Panel } from "../panels/common";

const R = 1.5;
const r = 0.55;
const NODES = 1800;   // 设计初值（非原视频精确测量）
const EDGES = 5200;   // 短/跨经纬连接

export const FairPTorus = memo(function FairPTorus() {
  const mountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const w = mount.clientWidth || 258;
    const h = mount.clientHeight || 200;
    if (w === 0 || h === 0) return;

    // 渲染器
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 100);
    camera.position.set(0, 1.6, 4.6);
    camera.lookAt(0, 0, 0);

    // 缓慢姿态摆动，不做 360° 自转
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.autoRotate = false;
    controls.enableZoom = true;
    controls.enablePan = false;

    // seeded RNG
    let seed = 20261210;
    const rng = () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    // 环面节点
    const positions = new Float32Array(NODES * 3);
    for (let i = 0; i < NODES; i++) {
      const u = rng() * Math.PI * 2;
      const v = rng() * Math.PI * 2;
      const x = (R + r * Math.cos(v)) * Math.cos(u);
      const y = (R + r * Math.cos(v)) * Math.sin(u);
      const z = r * Math.sin(v);
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;
    }

    // 节点 Points
    const pointsGeo = new THREE.BufferGeometry();
    pointsGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const pointsMat = new THREE.PointsMaterial({
      color: new THREE.Color("#C8C0E4"),
      size: 0.022,
      transparent: true,
      opacity: 0.35,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const points = new THREE.Points(pointsGeo, pointsMat);
    scene.add(points);

    // 边 LineSegments（经纬 + 跨经纬连接）
    const edgePositions = new Float32Array(EDGES * 2 * 3);
    const torusPoint = (u: number, v: number): [number, number, number] => [
      (R + r * Math.cos(v)) * Math.cos(u),
      (R + r * Math.cos(v)) * Math.sin(u),
      r * Math.sin(v),
    ];
    let ei = 0;
    for (let i = 0; i < EDGES && ei < EDGES * 2 * 3; i++) {
      const u1 = rng() * Math.PI * 2;
      const v1 = rng() * Math.PI * 2;
      // 相邻节点（跨经纬）
      const u2 = u1 + (rng() - 0.5) * 0.4;
      const v2 = v1 + (rng() - 0.5) * 0.4;
      const [x1, y1, z1] = torusPoint(u1, v1);
      const [x2, y2, z2] = torusPoint(u2, v2);
      edgePositions[ei++] = x1; edgePositions[ei++] = y1; edgePositions[ei++] = z1;
      edgePositions[ei++] = x2; edgePositions[ei++] = y2; edgePositions[ei++] = z2;
    }
    const edgesGeo = new THREE.BufferGeometry();
    edgesGeo.setAttribute("position", new THREE.BufferAttribute(edgePositions, 3));
    const edgesMat = new THREE.LineBasicMaterial({
      color: new THREE.Color("#A69CCB"),
      transparent: true,
      opacity: 0.14,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const edges = new THREE.LineSegments(edgesGeo, edgesMat);
    scene.add(edges);

    // 少量彩色脉冲节点（黄/青）
    const pulseCount = 24;
    const pulsePos = new Float32Array(pulseCount * 3);
    for (let i = 0; i < pulseCount; i++) {
      const u = rng() * Math.PI * 2;
      const v = rng() * Math.PI * 2;
      const [x, y, z] = torusPoint(u, v);
      pulsePos[i * 3] = x; pulsePos[i * 3 + 1] = y; pulsePos[i * 3 + 2] = z;
    }
    const pulseGeo = new THREE.BufferGeometry();
    pulseGeo.setAttribute("position", new THREE.BufferAttribute(pulsePos, 3));
    const pulseMat = new THREE.PointsMaterial({
      color: new THREE.Color("#D3A34A"),
      size: 0.04,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const pulse = new THREE.Points(pulseGeo, pulseMat);
    scene.add(pulse);

    // 环面整体旋转/缩放（参考视角：竖向偏斜椭圆）
    const group = new THREE.Group();
    group.add(points, edges, pulse);
    group.rotation.x = 0.5;
    group.rotation.z = -0.35;
    group.scale.set(1.0, 0.78, 1.0);
    scene.add(group);

    // 动画循环
    let raf = 0;
    let disposed = false;
    let last = performance.now();
    let visible = true;

    const onVisibility = () => {
      visible = !document.hidden;
    };
    document.addEventListener("visibilitychange", onVisibility);

    const animate = (now: number) => {
      if (disposed) return;
      raf = requestAnimationFrame(animate);
      if (!visible) return; // 离屏暂停
      const dt = (now - last) / 1000;
      last = now;
      // 缓慢姿态摆动（±3-8°）
      const t = now / 1000;
      group.rotation.y = Math.sin(t * 0.3) * 0.08;
      group.rotation.x = 0.5 + Math.sin(t * 0.22) * 0.05;
      // 微弱呼吸
      const breathe = 1 + Math.sin(t * 0.5) * 0.015;
      group.scale.setScalar(breathe);
      controls.update();
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(animate);

    // WebGL 丢失恢复
    const onLost = (e: Event) => {
      e.preventDefault();
    };
    renderer.domElement.addEventListener("webglcontextlost", onLost);

    // resize
    const onResize = () => {
      const cw = mount.clientWidth || w;
      const ch = mount.clientHeight || h;
      if (cw === 0 || ch === 0) return;
      renderer.setSize(cw, ch);
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
    };
    window.addEventListener("resize", onResize);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
      renderer.domElement.removeEventListener("webglcontextlost", onLost);
      controls.dispose();
      pointsGeo.dispose();
      edgesGeo.dispose();
      pulseGeo.dispose();
      pointsMat.dispose();
      edgesMat.dispose();
      pulseMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <Panel title="TOROIDAL FAIR-P" badge="FAIR-P ALPHA" badgeClass="badge-paper" className="area-torus">
      <div ref={mountRef} style={{ position: "absolute", inset: 0, minHeight: 160 }} />
      <div style={{ position: "absolute", left: 3, bottom: 3, fontSize: "7px", color: "var(--text-dim)" }}>
        VISUALIZATION · DEMO
      </div>
    </Panel>
  );
});
