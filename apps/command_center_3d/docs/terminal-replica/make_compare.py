#!/usr/bin/env python3
"""生成 reference / actual / overlay / diff 对比图（验收用）。"""
from PIL import Image, ImageChops
import sys, os

def main(ref_path, actual_path, out_dir):
    ref = Image.open(ref_path).convert("RGB")
    act = Image.open(actual_path).convert("RGB")

    # 统一尺寸（以 reference 为准）
    if act.size != ref.size:
        act = act.resize(ref.size, Image.LANCZOS)

    os.makedirs(out_dir, exist_ok=True)

    # clean reference
    ref.save(os.path.join(out_dir, "clean_reference.png"))
    # actual
    act.save(os.path.join(out_dir, "actual.png"))

    # overlay: 50% 半透明叠加
    overlay = Image.blend(ref, act, 0.5)
    overlay.save(os.path.join(out_dir, "overlay.png"))

    # diff: 像素差异
    diff = ImageChops.difference(ref, act)
    diff = diff.convert("L")
    diff.save(os.path.join(out_dir, "diff.png"))

    # 统计差异
    import numpy as np
    d = np.asarray(ImageChops.difference(ref, act).convert("L"), dtype=np.float32)
    total = d.size
    mean_diff = d.mean()
    # 差异像素比例（阈值 30）
    changed = (d > 30).sum() / total
    print(f"mean_diff={mean_diff:.2f} changed_pixels={changed*100:.2f}%")

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3])
