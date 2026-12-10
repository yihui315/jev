# 3D 环面性能报告

## 测试环境

| 项 | 值 |
|---|---|
| 浏览器 | Chrome headless（系统 Chrome，SwiftShader 软件渲染） |
| 视口 | 512×632（参考画布） |
| 节点数 | 1800（Points） |
| 边数 | 5200（LineSegments） |
| 脉冲节点 | 24（黄色/青色高亮） |
| DPR 上限 | 2 |

## 测量结果（3 秒采样）

| 指标 | 值 | 目标 |
|---|---|---|
| FPS | **60.2** | 60fps ✓ |
| 平均帧时间 | 16.62 ms | < 16.7ms ✓ |
| P95 帧时间 | 16.7 ms | 稳定无尖峰 ✓ |
| JS 堆内存 | 27.6 MB / 37.9 MB | 正常 ✓ |

## 性能设计要点

1. **单渲染器 + 独立 rAF**：仅一个 WebGL 渲染器，一次 requestAnimationFrame 循环。
2. **批量绘制**：1800 节点用单 `Points`，5200 边用单 `LineSegments`，各一次 draw call。
3. **稳定拓扑**：seeded PRNG 生成节点/边，不每帧重建几何体；动画仅变换 group 姿态。
4. **离屏暂停**：`visibilitychange` 时停止渲染循环。
5. **WebGL 丢失恢复**：监听 `webglcontextlost`，卸载时完整 dispose（几何体/材质/渲染器/controls）。
6. **DPR 上限 2**：`setPixelRatio(min(dpr, 2))` 控制高分屏开销。
7. **低性能降级**：如 FPS < 30，可降低 `NODES`/`EDGES` 常量（当前为设计初值，非原视频精确测量）。

## 结论

在软件渲染（SwiftShader）下仍达满帧 60fps，满足"默认 60fps、低性能降到 30fps"的执行要求。真实 GPU 环境下余量更大。

## 与参考视频的视觉对齐（诚实声明）

- 环面为**参数化纤维网络**（白紫 Points + LineSegments），非实心 TorusGeometry 材质、非预渲染视频。
- 节点/边权当前映射为 DEMO 资产相关性（`VISUALIZATION · DEMO` 标注），**未声称是量子模型**。
- 参考视频的"竖向偏斜椭圆、内孔偏右、外圈高密度、右侧向外拉伸轨迹"已通过 group 旋转/非均匀缩放/相机位置实现，需逐帧叠图微调至更接近。
