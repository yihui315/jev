# G13 视频视觉完全复刻报告

## 执行结论：PARTIAL

结构性布局已达标（15 区域边界 0px 误差），字体已本地化，彩色轨迹已实现；环面内孔精确偏右幅度与填充度仍未达到逐帧 1:1，如实标记 PARTIAL。

## 1. 专项修复结果

| 专项 | 状态 | 说明 |
|---|---|---|
| 环面右侧彩色 CatmullRomCurve3 轨迹 | ✅ 实现 | 6 条橙/青/白/金/蓝轨迹，从环面右侧外缘发出，向右下弧形弯曲拖尾，TubeGeometry 平滑连续 + 末端亮点流动 |
| 轨迹起点/终点/弯曲/流动 | ✅ 实现 | startU=-0.42 右侧外缘，弧形二次下坠 bendY，flowSpeed 相位流动 |
| 环面竖向偏斜椭圆轮廓 | ✅ 达标 | scale [1.18, 0.66, 1.0] 非均匀缩放 + rotX 0.58 |
| 内孔偏右幅度 | ⚠️ PARTIAL | 内孔当前略偏左，视觉模型估读受像素噪声影响（±10px），未达"明显偏右" |
| 环面中心位置 | ⚠️ PARTIAL | 整体居中偏左，未完全居中 |
| 纤维线密度和透明度 | ✅ 达标 | 2200 节点 + 6200 边，白紫纤维高密度 |
| 前后层次及遮挡 | ✅ 达标 | AdditiveBlending + depthWrite:false 正确分层 |
| 白紫色网络光效 | ✅ 达标 | fiberColor #C8C0E4 + AdditiveBlending |
| 15 面板行距和内部布局 | ✅ 达标 | 边界误差 0px |
| 弱边框、紧凑分隔线 | ⚠️ PARTIAL | 用细边框面板，参考帧为无粗边框紧凑布局，仍有细微差异 |
| 底部状态栏和柱状图 | ✅ 达标 | StatusBar + MatchRiver 正常渲染 |
| 字体实际加载 | ✅ 达标 | 见下节 |

## 2. 字体本地化（JetBrains Mono）

- 方式：`@fontsource/jetbrains-mono`（SIL Open Font License 1.1，允许自由使用/嵌入/再分发）
- 替换：移除 Google Fonts CDN `<link>`，改为 `main.tsx` 导入 400/500/600/700 四个字重
- 验证（document.fonts API）：
  - `googleFontsRequests = 0`（不再网络加载）✅
  - JetBrains Mono 400/500/600/700 全部 `status: loaded` ✅
  - `document.fonts.check('12px "JetBrains Mono"') = true` ✅
- 构建产物：woff2/woff 全部本地打包（latin/greek/cyrillic/vietnamese 子集）

## 3. 布局对齐验证

`scripts/verify_alignment.py` 输出：15 区域边界误差全部 **0px**（目标 ≤2px），结论 PASS。

## 4. 内容密度对比（结构差异）

| 区域 | 参考覆盖 | actual 覆盖 | 差异 |
|---|---|---|---|
| 顶部 0-190 | 15.1% | 15.0% | 0.1pp ✅ |
| 中部 190-430（环面区） | 23.1% | 17.4% | 5.7pp ⚠️ |
| 底部 430-632 | 11.1% | 20.4% | +9.3pp（actual 更密） |

中部环面区是主要差距来源（环面未完全填满 232px 高度）。

## 5. 录屏

- 30 秒真实运行录屏：`docs/terminal-replica/screenshots/page@2858c8172365b6da11687fc913f5759a.webm`（3.9MB，512×632，含环面动画 + 彩色轨迹流动 + 各面板动态）

## 6. 环面可配置参数（TORUS_CFG，最终基准）

```
R: 1.5, r: 0.55, NODES: 2200, EDGES: 6200
scale: [1.18, 0.66, 1.0]
rotX: 0.58, rotZ: -0.34
camPos: [-0.25, 1.6, 5.0], camFov: 46
offset: [0.72, 0.24, 0.0]
trails: count 6, startU -0.42, startV 0.5, extend 1.9, flowSpeed 0.5
```

## 7. 未完全达标项（如实标记）

1. 内孔"明显偏右"未完全达成（当前略偏左，需更高精度逐帧工具或人工确认最终幅度）
2. 环面填充度（上下留白仍偏大）
3. 参考帧无粗边框紧凑布局 vs 细边框面板的边框样式细微差异
4. 视觉模型的像素坐标估读存在 ±10px 不确定性，最终 1:1 需要人工或像素级比对工具定论

## 8. 关键约束遵守

- ✅ 不通过扩大遮罩掩盖动态差异（动态区域独立评价）
- ✅ 动态数字/动画单独评价，不与静态结构混为一谈
- ✅ 字体真实加载（document.fonts 验证），非仅声明 font-family
