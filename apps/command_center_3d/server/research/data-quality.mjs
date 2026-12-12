// server/research/data-quality.mjs — G24 数据质量检查
//
// 定位：对真实行情时间线做质量检查，输出 { ok, checks, gaps }。
// 检查项：样本量、NaN/Inf、价格非负、高低价自洽、时间连续性（缺口）、异常跳变。
// 质量不达标的 timeline 不得进入回测（fail-closed，避免垃圾进垃圾出）。

const MIN_BARS = 100;           // 回测最低样本量
const MAX_GAP_FRACTION = 0.10;  // 允许的最大缺口比例（缺口数 / 总 bar）
const MAX_JUMP_STD = 8;         // 单根异常跳变阈值（相对收益的 z-score）

export function checkDataQuality(timeline) {
  const checks = [];
  const series = timeline.series || [];

  // 1. 样本量
  const enoughBars = series.length >= MIN_BARS;
  checks.push({ name: "sample-size", ok: enoughBars, detail: `${series.length} bars (min ${MIN_BARS})` });

  // 2. NaN/Inf/非正价格
  const badPrice = series.filter((b) => !Number.isFinite(b.open) || !Number.isFinite(b.high) || !Number.isFinite(b.low) || !Number.isFinite(b.close) || b.close <= 0 || b.high <= 0 || b.low <= 0);
  checks.push({ name: "finite-positive-prices", ok: badPrice.length === 0, detail: `${badPrice.length} bad bars` });

  // 3. 高低价自洽（high >= low, high >= open/close, low <= open/close）
  const badHl = series.filter((b) => b.high < b.low || b.high < b.open || b.high < b.close || b.low > b.open || b.low > b.close);
  checks.push({ name: "high-low-consistency", ok: badHl.length === 0, detail: `${badHl.length} inconsistent bars` });

  // 4. 时间连续性（缺口检测：相邻 openTime 差 > 预期间隔 * 1.5）
  let gaps = 0;
  if (series.length >= 2) {
    const expected = series[1].openTime - series[0].openTime;
    for (let i = 1; i < series.length; i++) {
      const dt = series[i].openTime - series[i - 1].openTime;
      if (expected > 0 && dt > expected * 1.5) gaps++;
    }
  }
  const gapFraction = series.length ? gaps / series.length : 1;
  const gapsOk = gapFraction <= MAX_GAP_FRACTION;
  checks.push({ name: "temporal-continuity", ok: gapsOk, detail: `${gaps} gaps (${(gapFraction * 100).toFixed(1)}%)` });

  // 5. 异常跳变（相对收益的 z-score 超阈值）
  const returns = [];
  for (let i = 1; i < series.length; i++) {
    if (series[i - 1].close > 0) returns.push((series[i].close - series[i - 1].close) / series[i - 1].close);
  }
  let jumps = 0;
  if (returns.length >= 2) {
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const sd = Math.sqrt(returns.reduce((a, b) => a + (b - mean) ** 2, 0) / returns.length);
    if (sd > 0) {
      jumps = returns.filter((r) => Math.abs((r - mean) / sd) > MAX_JUMP_STD).length;
    }
  }
  checks.push({ name: "no-extreme-jumps", ok: jumps === 0, detail: `${jumps} extreme jumps (z>${MAX_JUMP_STD})` });

  const ok = checks.every((c) => c.ok);
  return { ok, checks, gaps, bars: series.length };
}
