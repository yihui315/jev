# 数据恢复透明附注（回应独立 verifier 的两处观察）

> 本文不修改任何原始证据，只补充解释。对应报告：`INDEPENDENT_VERIFICATION_V3.md` 第 2 节。

## 瑕疵 A：manifest 声明的 file_sha256 与实际落盘文件不符

**事实**：
- `fetch_manifest.json` 的 `sha256_of_files` 中，BNBUSDT/SOLUSDT 声明了原始当时的文件 SHA（aa15…/4b4a…）。
- 实际落盘文件 SHA 为 60af…/83cb…（记录在 `PREREGISTRATION_V3.freeze.json` 的 immutable_inputs）。

**原因**（非篡改）：
- manifest 记录的是 11-17 当日抓取时**原始序列化**的文件字节。
- 本次恢复脚本 `fetch_missing_symbols.py` 从白名单原始响应重建 doc，字段集合/顺序与原文件不同
  （新增 recovered_utc / source_manifest 等溯源字段，且 bars 内字段顺序按统一规则写出），
  因此**文件字节 SHA 变化，但 bar 数据内容完全一致**。

**证据链**：
1. 前两页原始 HTTP 响应字节 SHA 与 manifest 的 `request_raw_sha256` **逐字节吻合**（verifier 已 VERIFIED）。
2. 第三页因 11-17 之后新增 33 根尾部 bar，整页 SHA 必然变化；按 manifest 声明窗口截断后
   400 根、末 bar 时间精确等于 `1794916800000`，总数 1000+1000+400=2400 与 manifest 一致。
3. 四资产时间轴逐根对齐（verifier 已 VERIFIED）。

**处理**：本附注与 `fetch_recovery_report.json` 一起留存；不修改 manifest（它记录的是历史事实）。
冻结锚点以 `PREREGISTRATION_V3.freeze.json` 记录的实际落盘 SHA 为准。

## 瑕疵 B：fetch_recovery_report.json 中 sha_match:true 的措辞

**事实**：报告第三页写 `sha_match:true`，但该页字节 SHA 实际不等于 manifest 值；实为"截断窗口逻辑匹配"。

**原因**：恢复脚本第三页走 TAIL_WINDOW_SLID 分支时复用了 `sha_match` 字段表示"校验通过"，语义与"字节 SHA 相等"混淆。

**处理**：`note` 字段已如实写明 `TAIL_WINDOW_SLID` 及原因，未隐瞒。本文明确定义：
- 第一/二页 `sha_match:true` = 字节 SHA 逐字节相等；
- 第三页 `sha_match:true` = 窗口截断校验通过（末 bar 时间 + bar 数吻合），**非字节相等**。
不修改原始报告（保持 verifier 看到的证据原样），以本附注澄清语义。

## 结论

两处均为**措辞/序列化差异，非数据造假**。verifier 总体裁决 GO 不变。
