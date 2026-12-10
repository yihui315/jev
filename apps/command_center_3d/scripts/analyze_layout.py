#!/usr/bin/env python
"""G7 布局分析 v2 — 检测贯穿性面板分隔线（非文字噪声）。

改进：一条面板边框线会"贯穿"大部分宽度/高度（覆盖率 > 60%），
而文字行只在局部有边界。用覆盖率区分真正的网格线。
"""
import json
import numpy as np
from PIL import Image

def load(path):
    return np.asarray(Image.open(path).convert("RGB"), dtype=np.float32)

def lum(img):
    return 0.299*img[...,0] + 0.587*img[...,1] + 0.114*img[...,2]

def strong_boundary_mask(img, axis, thresh=22):
    """返回边界 mask：diff 超过 thresh 的像素。axis=0 沿 y（水平线），axis=1 沿 x。"""
    L = lum(img)
    d = np.abs(np.diff(L, axis=axis))
    return d > thresh

def spanning_lines(img, axis, coverage=0.55, min_len=20, merge_gap=3):
    """检测贯穿性网格线坐标。"""
    mask = strong_boundary_mask(img, axis)
    if axis == 0:
        # 每行（沿宽度）的边界覆盖率
        cover = mask.mean(axis=1)
        total = img.shape[1]
    else:
        cover = mask.mean(axis=0)
        total = img.shape[0]
    lines = [int(i) for i in range(len(cover)) if cover[i] >= coverage]
    # 合并相邻
    merged = []
    for x in lines:
        if not merged or x - merged[-1][-1] > merge_gap:
            merged.append([x])
        else:
            merged[-1].append(x)
    return [int(np.mean(g)) for g in merged]

def main():
    refs = {
        "ref_01": "D:/数据分析/wtip/docs/reference/01.png",
        "ref_02": "D:/数据分析/wtip/docs/reference/02.png",
        "ref_03": "D:/数据分析/wtip/docs/reference/03.png",
        "actual": "D:/数据分析/jev_quantproof/apps/command_center_3d/docs/terminal-replica/compare/actual.png",
    }
    out = {}
    for name, path in refs.items():
        img = load(path)
        h, w = img.shape[:2]
        out[name] = {
            "size": [w, h],
            "h_lines": spanning_lines(img, 0),
            "v_lines": spanning_lines(img, 1),
        }
    print(json.dumps(out, indent=2))

if __name__ == "__main__":
    main()
