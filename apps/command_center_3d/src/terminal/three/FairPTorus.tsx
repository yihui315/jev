/* Microfish Fair-P Torus — Three.js 三维纤维环面网络（最高视觉优先级）
 *
 * G8 重构要点：
 *  - 可配置几何参数（R/r/旋转/缩放/相机/倾斜），便于逐帧对照参考调参。
 *  - 竖向偏斜椭圆 + 内孔偏右：通过 group 旋转 + 非均匀缩放 + 相机偏移实现。
 *  - 提高纤维亮度与密度，修复 SwiftShader 下渲染过暗问题。
 *  - 填满 panel-body（去掉 minHeight 限制），按区域真实尺寸渲染。
 *
 * G13 专项（视频完全复刻）：
 *  - 环面右侧彩色 CatmullRomCurve3 轨迹（5-6 条橙/青/白弧形拖尾，从右侧外缘
 *    发出向右下/右上弯曲，平滑连续曲线 + 末端亮点节点，带动态流动）。
 *  - 内孔偏右幅度、环面中心位置、纤维密度/透明度、前后层次遮挡精细化。
 *
 * 参数化环面：x=(R+r·cos v)·cos u, y=(R+r·cos v)·sin u, z=r·sin v
 * 白紫纤维：Points + LineSegments 批量绘制，seeded RNG 保持拓扑稳定。
 * 性能：DPR 上限 2，离屏暂停，WebGL 丢失恢复，卸载 dispose。
 */
import { memo, useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Panel } from "../panels/common";

/* —— 可配置几何参数（G8：逐帧对照参考可调） —— */
const TORUS_CFG = {
  R: 1.5,             // 环面主半径
  r: 0.55,            // 管半径
  NODES: 2200,        // 节点数（纤维密度）
  EDGES: 6200,        // 边数（短/跨经纬连接）
  // 竖向偏斜椭圆：非均匀缩放（y 压扁，产生"竖向偏斜椭圆"轮廓）
  scale: [1.18, 0.66, 1.0] as [number, number, number],
  // 参考视角旋转（弧度）
  rotX: 0.58,         // 俯仰（前后倾，产生椭圆）
  rotZ: -0.34,        // 侧倾（内孔偏右）
  // 相机
  camPos: [-0.25, 1.6, 5.0] as [number, number, number],
  camFov: 46,
  // 环面中心在场景中的偏移（x 正=右移，y 正=上移）
  offset: [0.72, 0.24, 0.0] as [number, number, number],
  // 纤维视觉
  fiberColor: "#C8C0E4",
  fiberOpacity: 0.55,
  nodeSize: 0.028,
  nodeOpacity: 0.7,
  pulseColor: "#D3A34A",
  edgeColor: "#A69CCB",
  edgeOpacity: 0.28,
  // 姿态摆动幅度（弧度）
  swayY: 0.10,
  swayX: 0.06,
  breathe: 0.02,
  // —— G13 彩色轨迹（环面右侧弧形拖尾） ——
  trails: {
    count: 6,                       // 轨迹条数
    colors: ["#E8894A", "#59C6D8", "#E8E6F0", "#D3A34A", "#7FB8E0", "#F2A65A"], // 橙/青/白/金/蓝/橙
    segmentPoints: 28,              // 每条曲线采样点
    tubeRadius: 0.015,              // 曲线管半径（平滑连续）
    headRadius: 0.055,              // 末端亮点节点半径
    headOpacity: 0.95,
    opacity: 0.85,
    // 轨迹从环面右侧外缘（u 角≈-0.5 附近，即右侧）发出
    startU: -0.42,
    startV: 0.5,
    // 延伸长度（相对环面主半径）
    extend: 1.9,
    // 流动速度（相位推进）
    flowSpeed: 0.5,
  },
};

const R = TORUS_CFG.R;
const r = TORUS_CFG.r;
const NODES = TORUS_CFG.NODES;
const EDGES = TORUS_CFG.EDGES;

export const FairPTorus = memo(function FairPTorus() {
  const mountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const w = mount.clientWidth || 258;
    const h = mount.clientHeight || 232;
    if (w === 0 || h === 0) return;

    // 渲染器：不透明背景（贴合面板），preserveDrawingBuffer 保证截图/录屏时 buffer 不丢
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    renderer.setClearColor(new THREE.Color("#0B0C15"), 1);
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(TORUS_CFG.camFov, w / h, 0.1, 100);
    camera.position.set(...TORUS_CFG.camPos);
    camera.lookAt(0, 0, 0);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.autoRotate = false;
    controls.enableZoom = true;
    controls.enablePan = false;
    controls.target.set(0, 0, 0);

    // seeded RNG
    let seed = 20261210;
    const rng = () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const torusPoint = (u: number, v: number): [number, number, number] => [
      (R + r * Math.cos(v)) * Math.cos(u),
      (R + r * Math.cos(v)) * Math.sin(u),
      r * Math.sin(v),
    ];

    // 环面节点（经纬网格 + 少量随机，保证纤维网络形态）
    const positions = new Float32Array(NODES * 3);
    for (let i = 0; i < NODES; i++) {
      const u = rng() * Math.PI * 2;
      const v = rng() * Math.PI * 2;
      const [x, y, z] = torusPoint(u, v);
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;
    }

    // 节点 Points（提高亮度/密度）
    const pointsGeo = new THREE.BufferGeometry();
    pointsGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const pointsMat = new THREE.PointsMaterial({
      color: new THREE.Color(TORUS_CFG.fiberColor),
      size: TORUS_CFG.nodeSize,
      transparent: true,
      opacity: TORUS_CFG.nodeOpacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const points = new THREE.Points(pointsGeo, pointsMat);
    scene.add(points);

    // 边 LineSegments（经纬 + 跨经纬，增强纤维网络密度）
    const edgePositions = new Float32Array(EDGES * 2 * 3);
    let ei = 0;
    for (let i = 0; i < EDGES && ei < EDGES * 2 * 3; i++) {
      const u1 = rng() * Math.PI * 2;
      const v1 = rng() * Math.PI * 2;
      const u2 = u1 + (rng() - 0.5) * 0.32;
      const v2 = v1 + (rng() - 0.5) * 0.32;
      const [x1, y1, z1] = torusPoint(u1, v1);
      const [x2, y2, z2] = torusPoint(u2, v2);
      edgePositions[ei++] = x1; edgePositions[ei++] = y1; edgePositions[ei++] = z1;
      edgePositions[ei++] = x2; edgePositions[ei++] = y2; edgePositions[ei++] = z2;
    }
    const edgesGeo = new THREE.BufferGeometry();
    edgesGeo.setAttribute("position", new THREE.BufferAttribute(edgePositions, 3));
    const edgesMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(TORUS_CFG.edgeColor),
      transparent: true,
      opacity: TORUS_CFG.edgeOpacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const edges = new THREE.LineSegments(edgesGeo, edgesMat);
    scene.add(edges);

    // 彩色脉冲节点（黄/青），环面表面高亮
    const pulseCount = 32;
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
      color: new THREE.Color(TORUS_CFG.pulseColor),
      size: 0.05,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const pulse = new THREE.Points(pulseGeo, pulseMat);
    scene.add(pulse);

    // —— G13：环面右侧彩色 CatmullRomCurve3 轨迹（弧形拖尾） ——
    // 每条轨迹：从环面右侧外缘某点出发，向右外延伸并向下/上弯曲，
    // 用 CatmullRomCurve3 生成平滑连续曲线，配 TubeGeometry 或 Line + 末端亮点。
    const trailGroup = new THREE.Group();
    const trailCurves: { curve: THREE.CatmullRomCurve3; color: THREE.Color; head: THREE.Points }[] = [];
    const tr = TORUS_CFG.trails;
    for (let k = 0; k < tr.count; k++) {
      // 起点：环面右侧外缘（u 角固定右侧，v 角在起点附近散布）
      const u0 = tr.startU + (rng() - 0.5) * 0.18;
      const v0 = tr.startV + (rng() - 0.5) * 0.6;
      const [sx, sy, sz] = torusPoint(u0, v0);
      // 方向：向右外（x 正）+ 略微向下（y 负）+ 深浅（z 微扰），弧线弯曲
      const dirX = 1.0 + (rng() - 0.5) * 0.2;
      const dirY = -0.55 + (rng() - 0.5) * 0.7;   // 以向下为主，部分略向上
      const dirZ = (rng() - 0.5) * 0.4;
      const len = tr.extend * (0.75 + rng() * 0.6);
      // 控制点：起点 -> 中段（向外+弯曲） -> 末端（继续外延并下沉/上扬）
      const pts: THREE.Vector3[] = [];
      for (let j = 0; j < 4; j++) {
        const f = j / 3; // 0..1
        // 弧形：向外延伸 + 二次弯曲（先平缓后下坠，模拟拖尾）
        const bendY = -0.18 * f * f;   // 下坠加速
        const bendZ = Math.sin(f * Math.PI) * 0.18 * dirZ;
        pts.push(new THREE.Vector3(
          sx + dirX * len * f,
          sy + dirY * len * f + bendY,
          sz + bendZ,
        ));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      const color = new THREE.Color(tr.colors[k % tr.colors.length]);
      // 用 TubeGeometry 生成平滑连续管状曲线（比 Line 更符合"平滑连续细曲线"）
      const tubeGeo = new THREE.TubeGeometry(curve, tr.segmentPoints, tr.tubeRadius, 6, false);
      const tubeMat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: tr.opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const tube = new THREE.Mesh(tubeGeo, tubeMat);
      trailGroup.add(tube);
      // 末端亮点节点（连续曲线的端点高亮）
      const end = curve.getPoint(1);
      const headGeo = new THREE.BufferGeometry();
      headGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([end.x, end.y, end.z]), 3));
      const headMat = new THREE.PointsMaterial({
        color,
        size: tr.headRadius,
        transparent: true,
        opacity: tr.headOpacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const head = new THREE.Points(headGeo, headMat);
      trailGroup.add(head);
      trailCurves.push({ curve, color, head });
    }
    // trailGroup 稍后挂到主 group 下（共享旋转/缩放/偏移），此处不单独加入 scene

    // 环面整体变换：竖向偏斜椭圆 + 内孔偏右
    const group = new THREE.Group();
    group.add(points, edges, pulse);
    group.position.set(...TORUS_CFG.offset);
    group.rotation.x = TORUS_CFG.rotX;
    group.rotation.z = TORUS_CFG.rotZ;
    group.scale.set(...TORUS_CFG.scale);
    scene.add(group);

    // 轨迹跟随主环面（同一 group 的旋转/缩放/偏移），但独立添加以便流动
    // 注：trailGroup 已在 scene 顶层，这里将其挂到 group 下以共享姿态变换
    group.add(trailGroup);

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
      if (!visible) return;
      last = now;
      const t = now / 1000;
      // 缓慢姿态摆动（参考：不做 360° 自转）
      group.rotation.y = Math.sin(t * 0.3) * TORUS_CFG.swayY;
      group.rotation.x = TORUS_CFG.rotX + Math.sin(t * 0.22) * TORUS_CFG.swayX;
      // 微弱呼吸
      const breathe = 1 + Math.sin(t * 0.5) * TORUS_CFG.breathe;
      group.scale.set(TORUS_CFG.scale[0] * breathe, TORUS_CFG.scale[1] * breathe, TORUS_CFG.scale[2] * breathe);
      // 彩色轨迹动态流动：末端亮点沿曲线往返移动（相位各不相同）
      for (let k = 0; k < trailCurves.length; k++) {
        const { curve, head } = trailCurves[k];
        const phase = (t * TORUS_CFG.trails.flowSpeed + k * 0.16) % 1;
        // 往返流动（正弦映射），让亮点在曲线末端区段游走
        const f = 0.55 + 0.45 * Math.abs(Math.sin(phase * Math.PI));
        const p = curve.getPoint(f);
        (head.geometry.getAttribute("position") as THREE.BufferAttribute).setXYZ(0, p.x, p.y, p.z);
        (head.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      }
      controls.update();
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(animate);

    // WebGL 丢失恢复
    const onLost = (e: Event) => {
      e.preventDefault();
    };
    renderer.domElement.addEventListener("webglcontextlost", onLost);

    // resize：按真实尺寸填充
    const onResize = () => {
      const cw = mount.clientWidth || w;
      const ch = mount.clientHeight || h;
      if (cw === 0 || ch === 0) return;
      renderer.setSize(cw, ch);
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
    };
    window.addEventListener("resize", onResize);
    // 初始用 ResizeObserver 捕捉 panel-body 真实尺寸（flex 布局下 clientHeight 可能滞后）
    const ro = new ResizeObserver(() => onResize());
    ro.observe(mount);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
      ro.disconnect();
      renderer.domElement.removeEventListener("webglcontextlost", onLost);
      controls.dispose();
      pointsGeo.dispose();
      edgesGeo.dispose();
      pulseGeo.dispose();
      pointsMat.dispose();
      edgesMat.dispose();
      pulseMat.dispose();
      // 释放轨迹资源（tube geometry/material + head geometry/material）
      trailGroup.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        const pnts = obj as THREE.Points;
        if (mesh.geometry) mesh.geometry.dispose();
        if (pnts.geometry) pnts.geometry.dispose();
        const mat = (mesh.material || pnts.material) as THREE.Material | THREE.Material[];
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
      renderer.dispose();
      if (renderer.domElement.parentElement === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <Panel title="TOROIDAL FAIR-P" badge="FAIR-P ALPHA" badgeClass="badge-paper">
      <div ref={mountRef} style={{ position: "absolute", inset: 0 }} />
      <div style={{ position: "absolute", left: 3, bottom: 3, fontSize: "7px", color: "var(--text-dim)", pointerEvents: "none" }}>
        VISUALIZATION · DEMO
      </div>
    </Panel>
  );
});
